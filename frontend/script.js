const chatForm = document.getElementById("chatForm");
const messageInput = document.getElementById("messageInput");
const globalSearch = document.getElementById("globalSearch");
const chatMessages = document.getElementById("chatMessages");
const welcomeTime = document.getElementById("welcomeTime");
const containersList = document.getElementById("containersList");
const containersMeta = document.getElementById("containersMeta");
const summaryTotal = document.getElementById("summaryTotal");
const summaryRunning = document.getElementById("summaryRunning");
const summaryStopped = document.getElementById("summaryStopped");
const refreshContainersButton = document.getElementById("refreshContainers");
const toggleViewButton = document.getElementById("toggleView");
const dashboardView = document.getElementById("dashboardView");
const imagesView = document.getElementById("imagesView");
const currentViewLabel = document.getElementById("currentViewLabel");
const healthGrid = document.getElementById("healthGrid");
const statsSummary = document.getElementById("statsSummary");
const chartCanvas = document.getElementById("statsChart");
const ramChartCanvas = document.getElementById("ramChart");
const containerChartCanvas = document.getElementById("containerChart");
const deployChartCanvas = document.getElementById("deployChart");
const eventFeed = document.getElementById("eventFeed");
const imagesList = document.getElementById("imagesList");
const refreshHealthButton = document.getElementById("refreshHealth");
const refreshLogsButton = document.getElementById("refreshLogs");
const logsViewer = document.getElementById("logsViewer");
const containerSearch = document.getElementById("containerSearch");
const toastStack = document.getElementById("toastStack");
const toggleDashboardButton = document.getElementById("toggleDashboard");
const dockerStatus = document.getElementById("dockerStatus");
const dockerStatusText = document.getElementById("dockerStatusText");

const metricRunning = document.getElementById("metricRunning");
const metricStopped = document.getElementById("metricStopped");
const metricImages = document.getElementById("metricImages");
const metricCpu = document.getElementById("metricCpu");
const metricRam = document.getElementById("metricRam");
const metricDisk = document.getElementById("metricDisk");
const metricVersion = document.getElementById("metricVersion");
const sideRunning = document.getElementById("sideRunning");
const sideImages = document.getElementById("sideImages");
const sideCpu = document.getElementById("sideCpu");
const sideRam = document.getElementById("sideRam");
const sideVersion = document.getElementById("sideVersion");
const sideHealth = document.getElementById("sideHealth");

const CONTAINER_REFRESH_MS = 5000;
const REFRESH_COMMANDS = new Set([
  "/deploy",
  "/list",
  "/restart",
  "/cleanup",
  "/status",
  "/health",
  "/inspect",
  "/images",
  "/stats",
  "/logs",
  "/compose up",
]);

let activeView = "chat";
let allContainers = [];
let allImages = [];
let statsChart = null;
let ramChart = null;
let containerChart = null;
let deployChart = null;
let sparkCharts = {};
let cpuHistory = [];
let ramHistory = [];
let runningHistory = [];
let stoppedHistory = [];
let imageHistory = [];
let deployHistory = [];
let seenEvents = new Set();
let latestHealth = {};

welcomeTime.textContent = formatTime();

document.addEventListener("click", (event) => {
  const commandButton = event.target.closest("[data-command]");
  if (commandButton) {
    setCommand(commandButton.dataset.command);
  }
});

refreshContainersButton.addEventListener("click", () => {
  fetchContainers(true);
});

refreshHealthButton.addEventListener("click", () => {
  fetchHealth();
});

refreshLogsButton.addEventListener("click", () => {
  fetchLogs();
});

toggleViewButton.addEventListener("click", () => {
  activeView = activeView === "images" ? "chat" : "images";
  setActiveView();
});

toggleDashboardButton.addEventListener("click", () => {
  activeView = activeView === "dashboard" ? "chat" : "dashboard";
  setActiveView();
});

containerSearch.addEventListener("input", () => {
  renderContainers(allContainers);
});

globalSearch.addEventListener("input", () => {
  const value = globalSearch.value.trim();
  containerSearch.value = value;
  renderContainers(allContainers);
});

containersList.addEventListener("click", async (event) => {
  const actionButton = event.target.closest("[data-action]");
  if (!actionButton || actionButton.disabled) {
    return;
  }

  const action = actionButton.dataset.action;
  const { id, name } = actionButton.dataset;

  if (action === "stop") {
    await stopContainer(actionButton, id, name);
    return;
  }

  const commandMap = {
    start: `/deploy`,
    restart: `/restart`,
    logs: `/logs`,
    inspect: `/inspect ${name}`,
    delete: `/cleanup`,
  };

  if (commandMap[action]) {
    await sendCommand(commandMap[action]);
  }
});

chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  await sendCommand(messageInput.value.trim());
});

async function stopContainer(button, id, name) {
  button.disabled = true;
  button.innerHTML = `${iconMarkup("loader-2")} Stopping`;

  try {
    const response = await fetch(`/api/containers/${id}/stop`, {
      method: "POST",
    });
    const payload = await response.json();

    if (!response.ok) {
      appendMessage("bot", payload.message || "Unable to stop the container.");
    } else {
      appendBotResponse({
        message: payload.text || payload.message,
        data: payload,
      });
      showToast("Container Stopped", `${name} has been stopped.`);
    }
  } catch (error) {
    appendMessage("bot", `Unable to stop container ${name}.`);
  } finally {
    await fetchContainers(true);
  }
}

async function sendCommand(message) {
  if (!message) {
    return;
  }

  appendMessage("user", message);
  messageInput.value = "";
  messageInput.focus();

  const loadingMessage = appendLoadingMessage();

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message }),
    });

    const payload = await response.json();
    loadingMessage.remove();

    if (!response.ok) {
      appendMessage("bot", payload.error || payload.message || "Something went wrong.");
      return;
    }

    appendBotResponse(payload);
    notifyForCommand(payload);

    if (REFRESH_COMMANDS.has(payload.command)) {
      await fetchContainers(true);
      if (payload.command === "/health" || payload.command === "/status") {
        await fetchHealth();
      }
      if (payload.command === "/images") {
        await fetchImages();
      }
      if (payload.command === "/stats") {
        await fetchStats();
      }
      if (payload.command === "/logs") {
        await fetchLogs();
      }
    }
  } catch (error) {
    loadingMessage.remove();
    appendMessage("bot", "Unable to contact the backend. Please check if the server is running.");
  }
}

function setCommand(command) {
  messageInput.value = command;
  messageInput.focus();
}

async function fetchContainers(showRefreshingState = false) {
  if (showRefreshingState) {
    containersMeta.textContent = "Refreshing container inventory...";
  }

  try {
    const response = await fetch("/api/containers");
    const payload = await response.json();

    if (!response.ok) {
      allContainers = [];
      renderContainers([]);
      updateSummary({ total: 0, running: 0, stopped: 0 });
      updateDockerStatus(false);
      containersMeta.textContent =
        payload.message || "Docker is unavailable. Start Docker and refresh.";
      return;
    }

    allContainers = payload.containers || [];
    renderContainers(allContainers);
    updateSummary(payload.summary || { total: 0, running: 0, stopped: 0 });
    updateDockerStatus(true);
    containersMeta.textContent = `${payload.message} Last checked at ${formatTime()}`;
  } catch (error) {
    allContainers = [];
    renderContainers([]);
    updateSummary({ total: 0, running: 0, stopped: 0 });
    updateDockerStatus(false);
    containersMeta.textContent =
      "Unable to load containers. Make sure the backend and Docker are running.";
  }
}

async function fetchHealth() {
  try {
    const response = await fetch("/api/system/health");
    const payload = await response.json();
    if (!response.ok) {
      healthGrid.innerHTML = emptyState("Health data unavailable.", "Start Docker and refresh the dashboard.");
      updateDockerStatus(false);
      refreshIcons();
      return;
    }
    latestHealth = payload.health || {};
    renderHealth(latestHealth);
    updateHealthMetrics(latestHealth);
    updateDockerStatus(latestHealth.docker_status === "Running");
  } catch (error) {
    healthGrid.innerHTML = emptyState("Health data unavailable.", "The backend did not return system metrics.");
    updateDockerStatus(false);
    refreshIcons();
  }
}

async function fetchImages() {
  try {
    const response = await fetch("/api/images");
    const payload = await response.json();
    if (!response.ok) {
      imagesList.innerHTML = emptyState("Images unavailable.", "Docker image inventory could not be loaded.");
      refreshIcons();
      return;
    }
    allImages = payload.images || [];
    renderImages(allImages);
    updateImageMetrics(allImages.length);
  } catch (error) {
    imagesList.innerHTML = emptyState("Images unavailable.", "Docker image inventory could not be loaded.");
    refreshIcons();
  }
}

async function fetchStats() {
  try {
    const response = await fetch("/api/stats");
    const payload = await response.json();
    if (!response.ok) {
      statsSummary.innerHTML = '<span class="stat-pill"><strong>Awaiting</strong> stats</span>';
      return;
    }
    updateStats(payload.stats || {});
  } catch (error) {
    statsSummary.innerHTML = '<span class="stat-pill"><strong>Awaiting</strong> stats</span>';
  }
}

async function fetchEvents() {
  try {
    const response = await fetch("/api/events");
    const payload = await response.json();
    if (!response.ok) {
      return;
    }

    const events = payload.events || [];
    events.forEach((event) => {
      const key = `${event.container || "container"}:${event.action || "event"}:${event.timestamp || ""}`;
      if (seenEvents.has(key)) {
        return;
      }
      seenEvents.add(key);
      addEventItem(event);
      showToast("Docker Event", event.message || "A container event occurred.");
    });
  } catch (error) {
    // Keep event polling silent so the UI stays calm during daemon restarts.
  }
}

async function fetchLogs() {
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: "/logs" }),
    });
    const payload = await response.json();
    if (!response.ok) {
      logsViewer.textContent = payload.message || "Unable to load logs.";
      return;
    }
    const logs = payload.data?.logs || [];
    logsViewer.textContent = logs.join("\n");
  } catch (error) {
    logsViewer.textContent = "Unable to load logs from Docker.";
  }
}

function setActiveView() {
  dashboardView.classList.toggle("view-hidden", activeView !== "dashboard");
  imagesView.classList.toggle("view-hidden", activeView !== "images");
  chatMessages.classList.toggle("view-hidden", activeView !== "chat");

  if (activeView === "dashboard") {
    currentViewLabel.textContent = "Docker Dashboard";
    toggleDashboardButton.innerHTML = `${iconMarkup("message-square")} <span>Chat</span>`;
  } else if (activeView === "images") {
    currentViewLabel.textContent = "Images Inventory";
    toggleDashboardButton.innerHTML = `${iconMarkup("layout-dashboard")} <span>Dashboard</span>`;
  } else {
    currentViewLabel.textContent = "Operations Channel";
    toggleDashboardButton.innerHTML = `${iconMarkup("layout-dashboard")} <span>Dashboard</span>`;
  }

  toggleViewButton.innerHTML =
    activeView === "images"
      ? `${iconMarkup("message-square")} <span>Chat</span>`
      : `${iconMarkup("layers")} <span>Images</span>`;
  refreshIcons();
}

function updateSummary(summary) {
  const total = Number(summary.total ?? 0);
  const running = Number(summary.running ?? 0);
  const stopped = Number(summary.stopped ?? 0);

  summaryTotal.textContent = total;
  summaryRunning.textContent = running;
  summaryStopped.textContent = stopped;
  metricRunning.textContent = running;
  metricStopped.textContent = stopped;
  sideRunning.textContent = running;

  pushHistory(runningHistory, running);
  pushHistory(stoppedHistory, stopped);
  pushHistory(deployHistory, total);
  renderSparkline("runningSpark", runningHistory, "#10B981");
  renderSparkline("stoppedSpark", stoppedHistory, "#EF4444");
  renderContainerChart();
  renderDeployChart();
}

function updateHealthMetrics(health) {
  const cpu = numericPercent(health.cpu_percent);
  const ram = numericPercent(health.ram_percent);
  const disk = numericPercent(health.disk_percent);
  const version = health.docker_version || "--";
  const status = health.docker_status || "Unknown";

  metricCpu.textContent = `${formatMetricValue(health.cpu_percent)}%`;
  metricRam.textContent = `${formatMetricValue(health.ram_percent)}%`;
  metricDisk.textContent = `${formatMetricValue(health.disk_percent)}%`;
  metricVersion.textContent = version;
  sideCpu.textContent = `${formatMetricValue(health.cpu_percent)}%`;
  sideRam.textContent = `${formatMetricValue(health.ram_percent)}%`;
  sideVersion.textContent = version;
  sideHealth.textContent = status;

  pushHistory(cpuHistory, cpu);
  pushHistory(ramHistory, ram);
  renderSparkline("cpuSpark", cpuHistory, "#3B82F6");
  renderSparkline("ramSpark", ramHistory, "#06B6D4");
  renderSparkline("diskSpark", [disk * 0.72, disk * 0.84, disk], "#F59E0B");
  renderMainCharts();
}

function updateImageMetrics(count) {
  metricImages.textContent = count;
  sideImages.textContent = count;
  pushHistory(imageHistory, count);
  renderSparkline("imagesSpark", imageHistory, "#06B6D4");
}

function updateDockerStatus(isOnline) {
  dockerStatus.classList.toggle("online", isOnline);
  dockerStatus.classList.toggle("offline", !isOnline);
  dockerStatusText.textContent = isOnline ? "Connected" : "Unavailable";
}

function renderContainers(containers) {
  containersList.innerHTML = "";

  const query = (containerSearch.value || "").trim().toLowerCase();
  const filtered = containers.filter((container) => {
    const text = `${container.name} ${container.image} ${container.status} ${container.short_id}`.toLowerCase();
    return text.includes(query);
  });

  if (!filtered.length) {
    containersList.innerHTML = emptyState(
      "No matching containers.",
      "Deploy with /deploy or adjust your search filter."
    );
    refreshIcons();
    return;
  }

  filtered.forEach((container) => {
    const article = document.createElement("article");
    article.className = "container-card";

    const statusClass = container.status === "running" ? "running" : "stopped";
    const port = container.port ? `http://localhost:${escapeHtml(container.port)}` : "Not exposed";
    const safeName = escapeHtml(container.name);
    const safeId = escapeHtml(container.id);

    article.innerHTML = `
      <div class="container-card-top">
        <div class="container-title">
          <span>${iconMarkup("container")}</span>
          <div>
            <h3>${safeName}</h3>
            <p>${escapeHtml(container.image || "Unknown image")}</p>
          </div>
        </div>
        <span class="status-badge ${statusClass}">
          <span class="status-dot"></span>
          ${escapeHtml(container.status || "unknown")}
        </span>
      </div>
      <dl class="container-meta-grid">
        <div>
          <dt>Port</dt>
          <dd>${port}</dd>
        </div>
        <div>
          <dt>Container ID</dt>
          <dd>${escapeHtml(container.short_id || "Unknown")}</dd>
        </div>
        <div>
          <dt>Created Time</dt>
          <dd>Managed locally</dd>
        </div>
        <div>
          <dt>Image</dt>
          <dd>${escapeHtml(container.image || "Unknown")}</dd>
        </div>
      </dl>
      <div class="container-actions">
        <button class="container-action primary" type="button" data-action="start" data-id="${safeId}" data-name="${safeName}">
          ${iconMarkup("play")} Start
        </button>
        <button class="container-action danger" type="button" data-action="stop" data-id="${safeId}" data-name="${safeName}" ${container.status === "running" ? "" : "disabled"}>
          ${iconMarkup("square")} Stop
        </button>
        <button class="container-action" type="button" data-action="restart" data-id="${safeId}" data-name="${safeName}">
          ${iconMarkup("refresh-cw")} Restart
        </button>
        <button class="container-action" type="button" data-action="logs" data-id="${safeId}" data-name="${safeName}">
          ${iconMarkup("scroll-text")} Logs
        </button>
        <button class="container-action" type="button" data-action="inspect" data-id="${safeId}" data-name="${safeName}">
          ${iconMarkup("scan-search")} Inspect
        </button>
        <button class="container-action danger" type="button" data-action="delete" data-id="${safeId}" data-name="${safeName}">
          ${iconMarkup("trash-2")} Delete
        </button>
      </div>
    `;

    containersList.appendChild(article);
  });
  refreshIcons();
}

function renderHealth(health) {
  const cards = [
    {
      icon: "cpu",
      label: "CPU Usage",
      value: `${formatMetricValue(health.cpu_percent)}%`,
      detail: "Host processor load",
      percent: numericPercent(health.cpu_percent),
    },
    {
      icon: "memory-stick",
      label: "RAM Usage",
      value: `${formatMetricValue(health.ram_percent)}%`,
      detail: `${health.ram_used || "0 B"} / ${health.ram_total || "0 B"}`,
      percent: numericPercent(health.ram_percent),
    },
    {
      icon: "hard-drive",
      label: "Disk Usage",
      value: `${formatMetricValue(health.disk_percent)}%`,
      detail: `${health.disk_used || "0 B"} / ${health.disk_total || "0 B"}`,
      percent: numericPercent(health.disk_percent),
    },
    {
      icon: "timer",
      label: "System Uptime",
      value: health.uptime || "Unknown",
      detail: "Host availability",
      percent: 88,
    },
    {
      icon: "shield-check",
      label: "Docker Engine",
      value: health.docker_status || "Unknown",
      detail: "Daemon connectivity",
      percent: health.docker_status === "Running" ? 100 : 0,
    },
    {
      icon: "box",
      label: "Docker Version",
      value: health.docker_version || "Unknown",
      detail: "Engine release",
      percent: 100,
    },
  ];

  healthGrid.innerHTML = cards
    .map(
      (card) => `
        <article class="health-card">
          <div class="card-line">
            <small>${card.label}</small>
            <span>${iconMarkup(card.icon)}</span>
          </div>
          <strong>${escapeHtml(card.value)}</strong>
          <div class="meter"><span style="width: ${Math.max(0, Math.min(100, card.percent))}%"></span></div>
          <p>${escapeHtml(card.detail)}</p>
        </article>
      `
    )
    .join("");
  refreshIcons();
}

function updateStats(stats) {
  const cpu = Number(stats.cpu_percent || 0);
  const ram = Number(stats.memory_percent || 0);

  statsSummary.innerHTML = `
    <span class="stat-pill"><strong>${cpu}%</strong> CPU</span>
    <span class="stat-pill"><strong>${ram}%</strong> RAM</span>
    <span class="stat-pill"><strong>${escapeHtml(stats.memory_used || "0 B")}</strong> Used</span>
  `;

  pushHistory(cpuHistory, cpu);
  pushHistory(ramHistory, ram);
  metricCpu.textContent = `${cpu}%`;
  metricRam.textContent = `${ram}%`;
  sideCpu.textContent = `${cpu}%`;
  sideRam.textContent = `${ram}%`;
  renderMainCharts();
  renderSparkline("cpuSpark", cpuHistory, "#3B82F6");
  renderSparkline("ramSpark", ramHistory, "#06B6D4");
}

function renderMainCharts() {
  if (!window.Chart) {
    return;
  }

  statsChart = upsertLineChart(statsChart, chartCanvas, "CPU Usage", cpuHistory, "#3B82F6");
  ramChart = upsertLineChart(ramChart, ramChartCanvas, "RAM Usage", ramHistory, "#06B6D4");
}

function renderContainerChart() {
  if (!window.Chart || !containerChartCanvas) {
    return;
  }

  const labels = runningHistory.map((_, index) => `${index + 1}`);
  if (!containerChart) {
    containerChart = new window.Chart(containerChartCanvas, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: "Running", data: runningHistory, backgroundColor: "rgba(16, 185, 129, 0.72)", borderRadius: 6 },
          { label: "Stopped", data: stoppedHistory, backgroundColor: "rgba(239, 68, 68, 0.62)", borderRadius: 6 },
        ],
      },
      options: chartOptions(true),
    });
    return;
  }

  containerChart.data.labels = labels;
  containerChart.data.datasets[0].data = runningHistory;
  containerChart.data.datasets[1].data = stoppedHistory;
  containerChart.update();
}

function renderDeployChart() {
  if (!window.Chart || !deployChartCanvas) {
    return;
  }
  deployChart = upsertLineChart(deployChart, deployChartCanvas, "Container Count", deployHistory, "#F59E0B");
}

function upsertLineChart(chart, canvas, label, data, color) {
  if (!canvas) {
    return chart;
  }

  const labels = data.map((_, index) => `${index + 1}`);
  if (!chart) {
    return new window.Chart(canvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label,
            data,
            borderColor: color,
            backgroundColor: hexToRgba(color, 0.18),
            borderWidth: 2,
            tension: 0.38,
            fill: true,
            pointRadius: 0,
          },
        ],
      },
      options: chartOptions(false),
    });
  }

  chart.data.labels = labels;
  chart.data.datasets[0].data = data;
  chart.update();
  return chart;
}

function renderSparkline(canvasId, data, color) {
  if (!window.Chart) {
    return;
  }
  const canvas = document.getElementById(canvasId);
  if (!canvas) {
    return;
  }

  const chart = sparkCharts[canvasId];
  const labels = data.map((_, index) => `${index + 1}`);
  if (!chart) {
    sparkCharts[canvasId] = new window.Chart(canvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            data,
            borderColor: color,
            backgroundColor: hexToRgba(color, 0.18),
            borderWidth: 2,
            tension: 0.42,
            fill: true,
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: { x: { display: false }, y: { display: false } },
      },
    });
    return;
  }

  chart.data.labels = labels;
  chart.data.datasets[0].data = data;
  chart.update();
}

function renderImages(images) {
  if (!images.length) {
    imagesList.innerHTML = emptyState("No images found.", "Pull or build an image, then refresh this inventory.");
    refreshIcons();
    return;
  }

  imagesList.innerHTML = images
    .map(
      (image) => `
        <article class="image-card">
          <div class="image-card-top">
            <div class="container-title">
              <span>${iconMarkup("package")}</span>
              <div>
                <h3>${escapeHtml(image.repository || "Untitled image")}</h3>
                <p>${escapeHtml(image.tag || "latest")}</p>
              </div>
            </div>
            <span class="status-badge running">${escapeHtml(image.size || "0 B")}</span>
          </div>
          <dl class="container-meta-grid">
            <div>
              <dt>Image ID</dt>
              <dd>${escapeHtml(image.id || "Unknown")}</dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>${escapeHtml(image.created || "Unknown")}</dd>
            </div>
          </dl>
        </article>
      `
    )
    .join("");
  refreshIcons();
}

function addEventItem(event) {
  if (eventFeed.querySelector(".empty-state")) {
    eventFeed.innerHTML = "";
  }

  const item = document.createElement("article");
  item.className = "event-item";
  item.innerHTML = `
    <strong>${escapeHtml(event.message || "Container activity")}</strong>
    <span>${escapeHtml(event.timestamp || formatTime())}</span>
  `;
  eventFeed.prepend(item);
  while (eventFeed.children.length > 8) {
    eventFeed.removeChild(eventFeed.lastChild);
  }
}

function showToast(title, message) {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.innerHTML = `
    <strong>${escapeHtml(title)}</strong>
    <span>${escapeHtml(message)}</span>
  `;
  toastStack.appendChild(toast);
  setTimeout(() => {
    toast.classList.add("fade-out");
    setTimeout(() => toast.remove(), 350);
  }, 3200);
}

function notifyForCommand(payload) {
  const command = payload.command;
  const messages = {
    "/deploy": ["Deployment Successful", "A new container was deployed."],
    "/cleanup": ["Container Removed", "ChatOps containers were cleaned up."],
    "/restart": ["Restart Successful", "The latest running container was restarted."],
    "/status": ["Docker Connected", "Docker status refreshed."],
  };

  if (messages[command]) {
    showToast(messages[command][0], messages[command][1]);
  }
}

function appendMessage(role, text) {
  const article = document.createElement("article");
  article.className = `message ${role}`;

  if (role === "bot") {
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.innerHTML = iconMarkup("bot");
    article.appendChild(avatar);
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble";

  const paragraph = document.createElement("p");
  paragraph.textContent = text;

  const timestamp = document.createElement("span");
  timestamp.className = "timestamp";
  timestamp.textContent = formatTime();

  bubble.append(paragraph, timestamp);
  article.appendChild(bubble);
  chatMessages.appendChild(article);
  scrollToBottom(true);
  refreshIcons();

  return article;
}

function appendBotResponse(payload) {
  const article = document.createElement("article");
  article.className = "message bot";

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.innerHTML = iconMarkup("bot");

  const bubble = document.createElement("div");
  bubble.className = "bubble";

  const paragraph = document.createElement("p");
  paragraph.textContent = payload.message;
  bubble.appendChild(paragraph);

  const data = payload.data || {};

  appendDetail(bubble, data.details);
  appendKeyList(bubble, data.stats && [
    `Total containers: ${data.stats.total_containers ?? "-"}`,
    `Running containers: ${data.stats.running_containers ?? "-"}`,
    `Docker version: ${data.stats.docker_version ?? "-"}`,
  ]);
  appendKeyList(bubble, data.health && [
    `CPU: ${data.health.cpu_percent}%`,
    `RAM: ${data.health.ram_percent}%`,
    `Docker: ${data.health.docker_status}`,
  ]);
  appendKeyList(bubble, data.inspect && [
    `Name: ${data.inspect.name}`,
    `Status: ${data.inspect.status}`,
    `Image: ${data.inspect.image}`,
    `IP: ${data.inspect.ip_address}`,
  ]);

  if (data.images) {
    appendKeyList(
      bubble,
      data.images.slice(0, 5).map((image) => `${image.repository}:${image.tag} | ${image.size}`)
    );
  }

  if (data.progress) {
    appendKeyList(bubble, data.progress.map((step) => `${step.label} (${step.status})`));
  }

  appendDetail(bubble, data.service && `Container: ${data.service}`);

  appendKeyList(bubble, data.container && [
    `Name: ${data.container.name}`,
    `Status: ${data.container.status}`,
    `Port: ${data.container.port ? `http://localhost:${data.container.port}` : "Not exposed"}`,
  ]);

  if (data.containers) {
    appendKeyList(
      bubble,
      data.containers.map(
        (container) =>
          `${container.name} | ${container.status} | ${container.port ? `http://localhost:${container.port}` : "Not exposed"}`
      )
    );
  }

  if (data.logs) {
    const logs = document.createElement("pre");
    logs.className = "log-list";
    logs.textContent = data.logs.join("\n");
    bubble.appendChild(logs);
  }

  if (data.removed && data.removed.length) {
    appendKeyList(bubble, data.removed);
  }

  const timestamp = document.createElement("span");
  timestamp.className = "timestamp";
  timestamp.textContent = data.timestamp || formatTime();
  bubble.appendChild(timestamp);

  article.append(avatar, bubble);
  chatMessages.appendChild(article);
  scrollToBottom(true);
  refreshIcons();
}

function appendDetail(parent, text) {
  if (!text) {
    return;
  }
  const detail = document.createElement("p");
  detail.textContent = text;
  detail.className = "detail-copy";
  parent.appendChild(detail);
}

function appendKeyList(parent, items) {
  if (!items || !items.length) {
    return;
  }
  const list = document.createElement("ul");
  list.className = "meta-list";
  items.forEach((text) => {
    const item = document.createElement("li");
    item.textContent = text;
    list.appendChild(item);
  });
  parent.appendChild(list);
}

function appendLoadingMessage() {
  const article = document.createElement("article");
  article.className = "message bot";

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.innerHTML = iconMarkup("bot");

  const bubble = document.createElement("div");
  bubble.className = "bubble";

  const label = document.createElement("p");
  label.textContent = "Processing Docker command";
  label.className = "detail-copy";

  const loading = document.createElement("div");
  loading.className = "typing-indicator";
  loading.innerHTML = "<span></span><span></span><span></span>";

  bubble.append(label, loading);
  article.append(avatar, bubble);
  chatMessages.appendChild(article);
  scrollToBottom(true);
  refreshIcons();

  return article;
}

function isChatScrolledToBottom() {
  return chatMessages.scrollTop + chatMessages.clientHeight >= chatMessages.scrollHeight - 32;
}

function scrollToBottom(force = false) {
  if (force || isChatScrolledToBottom()) {
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
}

function formatTime() {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function emptyState(title, detail) {
  return `
    <article class="empty-state">
      <span>${iconMarkup("sparkles")}</span>
      <p>${escapeHtml(title)}</p>
      <span>${escapeHtml(detail || "")}</span>
    </article>
  `;
}

function pushHistory(history, value) {
  if (history.length >= 18) {
    history.shift();
  }
  history.push(Number.isFinite(value) ? value : 0);
}

function numericPercent(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function formatMetricValue(value) {
  if (value === "Unavailable" || value === undefined || value === null) {
    return "0";
  }
  return String(value);
}

function chartOptions(showLegend) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: showLegend,
        labels: { color: "#94A3B8", boxWidth: 10, usePointStyle: true },
      },
    },
    scales: {
      x: {
        grid: { color: "rgba(255,255,255,0.04)" },
        ticks: { color: "#64748B", maxTicksLimit: 6 },
      },
      y: {
        beginAtZero: true,
        grid: { color: "rgba(255,255,255,0.06)" },
        ticks: { color: "#64748B", maxTicksLimit: 5 },
      },
    },
  };
}

function hexToRgba(hex, alpha) {
  const clean = hex.replace("#", "");
  const bigint = parseInt(clean, 16);
  const r = (bigint >> 16) & 255;
  const g = (bigint >> 8) & 255;
  const b = bigint & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function iconMarkup(name) {
  return `<span data-lucide="${name}"></span>`;
}

function refreshIcons() {
  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value ?? "";
  return div.innerHTML;
}

setActiveView();
refreshIcons();
fetchContainers();
fetchHealth();
fetchImages();
fetchStats();
fetchLogs();
fetchEvents();
setInterval(() => {
  fetchContainers();
  fetchHealth();
  fetchImages();
  fetchStats();
  fetchEvents();
}, CONTAINER_REFRESH_MS);
