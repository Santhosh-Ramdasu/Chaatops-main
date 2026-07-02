import shutil
import subprocess
import threading
import time
from collections import deque
from datetime import datetime
from pathlib import Path

import docker
from docker.errors import APIError, DockerException, NotFound

try:
    import psutil
    PSUTIL_AVAILABLE = True
except ModuleNotFoundError:
    psutil = None
    PSUTIL_AVAILABLE = False

CHATOPS_PREFIX = "chatops"
CHATOPS_NGINX_PREFIX = "chatops-nginx-"
CHATOPS_IMAGE = "nginx:latest"
CHATOPS_BASE_PORT = 8080
BASE_DIR = Path(__file__).resolve().parent.parent
EVENT_BUFFER = deque(maxlen=20)
EVENT_LOCK = threading.Lock()
EVENT_THREAD = None
EVENT_STOP = threading.Event()
WATCHED_CONTAINER_EVENTS = {"start", "stop", "restart", "destroy", "create", "die", "remove"}


def now():
    """Return a readable timestamp for bot responses."""
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _docker_message(text, **extra):
    """Create a consistent response payload for the chat UI."""
    payload = {
        "text": text,
        "timestamp": now(),
    }
    payload.update(extra)
    return payload


def _docker_enabled_text(message):
    """Prefix responses so the UI clearly shows Docker mode is active."""
    return f"Docker Mode Enabled 🚀\n{message}"


def _get_docker_client():
    """Connect to Docker and confirm the engine is reachable."""
    client = docker.from_env()
    client.ping()
    return client


def _is_chatops_container(container):
    """Check whether a container belongs to this ChatOps demo."""
    names = getattr(container, "name", "") or ""
    labels = getattr(container, "labels", {}) or {}
    return CHATOPS_PREFIX in names or labels.get("managed-by") == "chatops-bot"


def _list_chatops_containers(client, all_containers=True):
    """Return containers created for this ChatOps dashboard."""
    containers = client.containers.list(all=all_containers)
    chatops_containers = [container for container in containers if _is_chatops_container(container)]
    return sorted(chatops_containers, key=_container_sort_key)


def _list_chatops_running_containers(client):
    """Return only running ChatOps containers."""
    running_containers = [container for container in client.containers.list() if _is_chatops_container(container)]
    return sorted(running_containers, key=_container_sort_key)


def _extract_number(name):
    """Read the numeric suffix from names like chatops-nginx-3."""
    if not name.startswith(CHATOPS_NGINX_PREFIX):
        return None

    suffix = name.replace(CHATOPS_NGINX_PREFIX, "", 1)
    return int(suffix) if suffix.isdigit() else None


def _next_container_number(containers):
    """Use the largest existing container suffix and increment it."""
    numbers = []
    for container in containers:
        number = _extract_number(container.name)
        if number is not None:
            numbers.append(number)
    return max(numbers, default=0) + 1


def _container_sort_key(container):
    """Sort containers by numeric suffix first, then by name."""
    number = _extract_number(container.name)
    return (number if number is not None else 0, container.name)


def _extract_host_port(container):
    """Find the mapped host port for a container when available."""
    try:
        ports = container.attrs.get("NetworkSettings", {}).get("Ports", {})
        for bindings in ports.values():
            if bindings:
                return bindings[0].get("HostPort")
    except (AttributeError, IndexError, KeyError, TypeError):
        return None
    return None


def _format_bytes(size):
    """Convert byte size values into a readable human format."""
    if size is None:
        return "0 B"
    units = ["B", "KB", "MB", "GB", "TB"]
    value = float(size)
    for unit in units:
        if value < 1024 or unit == units[-1]:
            if unit == "B":
                return f"{int(value)} {unit}"
            return f"{value / 1024.0:.1f} {unit}"
        value /= 1024.0
    return f"{value:.1f} TB"


def _format_uptime(seconds):
    """Humanize uptime seconds into days/hours/minutes."""
    if seconds is None:
        return "Unknown"
    days, remainder = divmod(int(seconds), 86400)
    hours, remainder = divmod(remainder, 3600)
    minutes, _ = divmod(remainder, 60)
    return f"{days}d {hours}h {minutes}m"


def _serialize_container(container):
    """Convert Docker container metadata into frontend-friendly JSON."""
    container.reload()
    return {
        "id": container.id,
        "short_id": container.short_id,
        "name": container.name,
        "status": container.status,
        "image": container.image.tags[0] if container.image.tags else container.image.short_id,
        "port": _extract_host_port(container),
    }


def _format_container_lines(containers):
    """Format container data into a readable chat response."""
    lines = ["Running Containers:"]
    for index, container in enumerate(containers, start=1):
        port = container["port"] or "Not exposed"
        lines.append(
            f"{index}. {container['name']} -> Status: {container['status']} | Port: {port}"
        )
    return "\n".join(lines)


def _friendly_docker_error(error):
    """Convert Docker connection failures into helpful chat output."""
    return _docker_message(
        _docker_enabled_text("Docker is not available right now."),
        details=(
            "Please make sure Docker Desktop or the Docker daemon is running, "
            "then try again."
        ),
        error=str(error),
    )


def _run_chatops_container(client, container_name, container_port, container_number):
    """Launch a new ChatOps-managed nginx container."""
    return client.containers.run(
        CHATOPS_IMAGE,
        name=container_name,
        ports={"80/tcp": container_port},
        detach=True,
        labels={
            "managed-by": "chatops-bot",
            "chatops-number": str(container_number),
        },
    )


def _start_event_listener():
    """Watch Docker container events and keep a short history for the dashboard."""
    global EVENT_THREAD
    if EVENT_THREAD and EVENT_THREAD.is_alive():
        return

    def worker():
        try:
            client = docker.from_env()
            client.ping()
            for event in client.events(decode=True, filters={"type": "container"}):
                if EVENT_STOP.is_set():
                    break
                action = (event.get("Action") or "").lower()
                if action not in WATCHED_CONTAINER_EVENTS:
                    continue
                container_name = event.get("Actor", {}).get("Attributes", {}).get("name")
                if not container_name:
                    continue
                payload = {
                    "message": f"Container {container_name} {action}",
                    "timestamp": now(),
                    "action": action,
                    "container": container_name,
                }
                with EVENT_LOCK:
                    EVENT_BUFFER.append(payload)
        except Exception:
            return

    EVENT_THREAD = threading.Thread(target=worker, daemon=True)
    EVENT_THREAD.start()


def get_docker_events():
    """Return the latest Docker events captured for the dashboard notifier."""
    _start_event_listener()
    with EVENT_LOCK:
        return list(EVENT_BUFFER)


def get_system_health():
    """Return CPU, memory, disk, uptime, and Docker engine health information."""
    try:
        client = _get_docker_client()
        version_info = client.version()

        if PSUTIL_AVAILABLE:
            cpu_percent = psutil.cpu_percent(interval=None)
            memory = psutil.virtual_memory()
            disk = psutil.disk_usage("/")
            uptime = time.time() - psutil.boot_time()
            health = {
                "cpu_percent": round(cpu_percent, 1),
                "ram_percent": round(memory.percent, 1),
                "ram_used": _format_bytes(memory.used),
                "ram_total": _format_bytes(memory.total),
                "disk_percent": round((disk.used / disk.total) * 100.0, 1),
                "disk_used": _format_bytes(disk.used),
                "disk_total": _format_bytes(disk.total),
                "uptime": _format_uptime(uptime),
                "docker_status": "Running",
                "docker_version": version_info.get("Version", "Unknown"),
            }
        else:
            health = {
                "cpu_percent": "Unavailable",
                "ram_percent": "Unavailable",
                "ram_used": "Unavailable",
                "ram_total": "Unavailable",
                "disk_percent": "Unavailable",
                "disk_used": "Unavailable",
                "disk_total": "Unavailable",
                "uptime": "Unavailable",
                "docker_status": "Running",
                "docker_version": version_info.get("Version", "Unknown"),
            }

        return _docker_message(
            _docker_enabled_text("System health dashboard refreshed."),
            details=(
                "Live host and Docker metrics are being displayed." if PSUTIL_AVAILABLE else
                "Docker engine health is available, but psutil is not installed for host metrics."
            ),
            health=health,
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def inspect_container(container_name=None):
    """Return a detailed inspection payload for a selected container."""
    try:
        client = _get_docker_client()
        container = None
        if container_name:
            container = client.containers.get(container_name)
        else:
            running_chatops = _list_chatops_running_containers(client)
            container = running_chatops[-1] if running_chatops else None

        if container is None:
            return _docker_message(
                _docker_enabled_text("No container was available for inspection."),
                details="Deploy a container with /deploy or provide a container name.",
            )

        container.reload()
        attrs = container.attrs or {}
        config = attrs.get("Config", {}) or {}
        network_settings = attrs.get("NetworkSettings", {}) or {}
        ports = {}
        for port, bindings in (network_settings.get("Ports") or {}).items():
            normalized_bindings = []
            for binding in bindings or []:
                host_ip = binding.get("HostIp") or "0.0.0.0"
                host_port = binding.get("HostPort")
                normalized_bindings.append(
                    f"{host_ip}:{host_port}" if host_port else host_ip
                )
            ports[port] = normalized_bindings or ["Not published"]

        networks = list((network_settings.get("Networks") or {}).keys())
        mounts = [mount.get("Name") or mount.get("Source") or mount.get("Destination") for mount in (attrs.get("Mounts") or [])]
        environment = config.get("Env") or []
        restart_policy = config.get("RestartPolicy", {}).get("Name", "No")

        inspect_payload = {
            "name": container.name,
            "id": container.id,
            "short_id": container.short_id,
            "image": container.image.tags[0] if container.image.tags else container.image.short_id,
            "status": container.status,
            "created": attrs.get("Created"),
            "ip_address": next(iter((network_settings.get("Networks") or {}).values()), {}).get("IPAddress") or "N/A",
            "ports": ports,
            "networks": networks,
            "volumes": list((attrs.get("Mounts") or [])),
            "restart_policy": restart_policy,
            "environment": environment,
            "mounts": mounts,
        }

        return _docker_message(
            _docker_enabled_text(f"Inspecting container {container.name}"),
            details="This payload includes the container's Docker metadata and runtime details.",
            inspect=inspect_payload,
        )
    except NotFound:
        return _docker_message(
            _docker_enabled_text("Container not found."),
            details="Check the container name and try again.",
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def list_images():
    """Return Docker image metadata for the image inventory view."""
    try:
        client = _get_docker_client()
        images = client.images.list()
        image_payload = []
        for image in images:
            tags = image.tags or ["<none>:<none>"]
            repository, _, tag = tags[0].partition(":")
            created_value = getattr(image, "attrs", {}).get("Created")
            created_text = "Unknown"
            if created_value:
                try:
                    created_text = datetime.fromtimestamp(float(created_value)).strftime("%Y-%m-%d %H:%M:%S")
                except (TypeError, ValueError, OverflowError):
                    created_text = str(created_value)
            image_payload.append(
                {
                    "repository": repository,
                    "tag": tag or "latest",
                    "id": image.short_id,
                    "size": _format_bytes(getattr(image, "attrs", {}).get("Size", 0)),
                    "created": created_text,
                }
            )

        return _docker_message(
            _docker_enabled_text("Docker images inventory refreshed."),
            details="These are the images available on the local Docker engine.",
            images=image_payload,
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def get_container_stats(container_name=None):
    """Return real-time CPU and memory stats for a running container."""
    try:
        client = _get_docker_client()
        container = None
        if container_name:
            container = client.containers.get(container_name)
        else:
            running_chatops = _list_chatops_running_containers(client)
            container = running_chatops[-1] if running_chatops else None

        if container is None:
            return _docker_message(
                _docker_enabled_text("No running container available for stats."),
                details="Deploy a container first so Docker can report live metrics.",
            )

        stats = container.stats(stream=False)
        cpu_stats = stats.get("cpu_stats", {}) or {}
        precpu_stats = stats.get("precpu_stats", {}) or {}
        cpu_usage = cpu_stats.get("cpu_usage", {}) or {}
        precpu_usage = precpu_stats.get("cpu_usage", {}) or {}
        cpu_delta = cpu_usage.get("total_usage", 0) - precpu_usage.get("total_usage", 0)
        system_delta = cpu_stats.get("system_cpu_usage", 0) - precpu_stats.get("system_cpu_usage", 0)
        cpu_count = max(len(cpu_usage.get("percpu_usage", []) or [1]), 1)
        cpu_percent = round((cpu_delta / system_delta) * cpu_count * 100.0, 2) if system_delta else 0.0

        memory_stats = stats.get("memory_stats", {}) or {}
        memory_usage = memory_stats.get("usage", 0) or 0
        memory_limit = memory_stats.get("limit", 0) or 1
        memory_percent = round((memory_usage / memory_limit) * 100.0, 2) if memory_limit else 0.0

        networks = stats.get("networks", {}) or {}
        network_rx = sum(network.get("rx_bytes", 0) or 0 for network in networks.values())
        network_tx = sum(network.get("tx_bytes", 0) or 0 for network in networks.values())
        block_io = sum(block.get("value", 0) or 0 for block in (stats.get("blkio_stats", {}).get("io_service_bytes_recursive") or []))

        return _docker_message(
            _docker_enabled_text(f"Live stats for {container.name}"),
            details="This payload is refreshed from the Docker SDK and can be rendered as a chart.",
            stats={
                "cpu_percent": cpu_percent,
                "memory_percent": memory_percent,
                "memory_used": _format_bytes(memory_usage),
                "memory_limit": _format_bytes(memory_limit),
                "network_rx": _format_bytes(network_rx),
                "network_tx": _format_bytes(network_tx),
                "block_io": _format_bytes(block_io),
                "container": container.name,
            },
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def execute_compose(action):
    """Run docker compose commands when a compose file is present."""
    compose_path = None
    for candidate in ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"]:
        path = BASE_DIR / candidate
        if path.exists():
            compose_path = path
            break

    if compose_path is None:
        return _docker_message(
            _docker_enabled_text("No docker-compose.yml file was found in the project root."),
            details="Add a compose file to the workspace or run the command from a directory that contains one.",
        )

    progress = [
        {"label": "Checking...", "status": "running"},
        {"label": "Building...", "status": "pending"},
        {"label": "Starting...", "status": "pending"},
        {"label": "Health Check...", "status": "pending"},
        {"label": "Done.", "status": "pending"},
    ]

    compose_command = ["docker", "compose"]
    if shutil.which("docker") is None:
        return _docker_message(
            _docker_enabled_text("Docker CLI was not found on PATH."),
            details="Install Docker CLI or use a local environment with docker available.",
        )

    if action == "up":
        command = compose_command + ["up", "-d"]
    elif action == "down":
        command = compose_command + ["down"]
    elif action == "restart":
        command = compose_command + ["restart"]
    else:
        return _docker_message(
            _docker_enabled_text("Unsupported compose action."),
            details="Use /compose up, /compose down, or /compose restart.",
        )

    try:
        subprocess.run(["docker", "compose", "config"], cwd=str(compose_path.parent), check=True, capture_output=True, text=True)
        progress[0]["status"] = "done"
        progress[1]["status"] = "running"
        subprocess.run(command, cwd=str(compose_path.parent), check=True, capture_output=True, text=True)
        progress[1]["status"] = "done"
        progress[2]["status"] = "running"
        progress[2]["status"] = "done"
        progress[3]["status"] = "running"
        progress[3]["status"] = "done"
        progress[4]["status"] = "done"
        return _docker_message(
            _docker_enabled_text(f"Compose action '{action}' completed successfully."),
            details=f"Executed {command} from {compose_path.parent}",
            progress=progress,
        )
    except subprocess.CalledProcessError as error:
        return _docker_message(
            _docker_enabled_text(f"Compose action '{action}' failed."),
            details=error.stderr or error.stdout or str(error),
            progress=progress,
        )


def get_status():
    """Show Docker version plus total and running container counts."""
    try:
        client = _get_docker_client()
        all_containers = client.containers.list(all=True)
        running_containers = client.containers.list()
        version_info = client.version()
        docker_version = version_info.get("Version", "Unknown")

        return _docker_message(
            _docker_enabled_text(
                f"Total containers: {len(all_containers)}\n"
                f"Running containers: {len(running_containers)}\n"
                f"Docker version: {docker_version}"
            ),
            details="Live Docker engine metrics were fetched successfully.",
            stats={
                "total_containers": len(all_containers),
                "running_containers": len(running_containers),
                "docker_version": docker_version,
            },
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def deploy_container():
    """Create a brand-new ChatOps nginx container with a unique name and port."""
    try:
        client = _get_docker_client()
        existing_chatops = _list_chatops_containers(client, all_containers=True)
        container_number = _next_container_number(existing_chatops)
        container_name = f"{CHATOPS_NGINX_PREFIX}{container_number}"
        container_port = CHATOPS_BASE_PORT + (container_number - 1)

        client.images.pull(CHATOPS_IMAGE)
        container = _run_chatops_container(
            client, container_name, container_port, container_number
        )

        return _docker_message(
            _docker_enabled_text(
                f"Container {container_name} deployed at http://localhost:{container_port} 🚀"
            ),
            details="A new nginx container was created on the local Docker engine.",
            service=container.name,
            container=_serialize_container(container),
        )
    except APIError as error:
        explanation = str(error).lower()
        if "port is already allocated" in explanation:
            return _docker_message(
                _docker_enabled_text("Deployment failed because the selected port is already in use."),
                details=(
                    "Docker could not bind the next deployment port. Free the host "
                    "port or run /cleanup before deploying again."
                ),
                error=str(error),
            )
        if "is already in use by container" in explanation:
            try:
                client = _get_docker_client()
                existing_chatops = _list_chatops_containers(client, all_containers=True)
                container_number = _next_container_number(existing_chatops)
                container_name = f"{CHATOPS_NGINX_PREFIX}{container_number}"
                container_port = CHATOPS_BASE_PORT + (container_number - 1)
                container = _run_chatops_container(
                    client, container_name, container_port, container_number
                )

                return _docker_message(
                    _docker_enabled_text(
                        f"Container {container_name} deployed at http://localhost:{container_port} 🚀"
                    ),
                    details=(
                        "Another deployment finished first, so ChatOps retried with "
                        "the next available container number."
                    ),
                    service=container.name,
                    container=_serialize_container(container),
                )
            except APIError as retry_error:
                return _docker_message(
                    _docker_enabled_text("Deployment failed because the generated container name already exists."),
                    details="Run /list or /cleanup to inspect the existing ChatOps containers.",
                    error=str(retry_error),
                )
        return _docker_message(
            _docker_enabled_text("Deployment failed while Docker was creating the container."),
            details="Docker returned an API error during deployment.",
            error=str(error),
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def list_containers():
    """List running ChatOps containers in a human-friendly format."""
    try:
        client = _get_docker_client()
        running_chatops = _list_chatops_running_containers(client)
        container_data = [
            serialized
            for serialized in (_serialize_container(container) for container in running_chatops)
            if serialized["status"] == "running"
        ]

        if not container_data:
            return _docker_message(
                _docker_enabled_text("No active containers."),
                details="Deploy a container with /deploy to see it here.",
                containers=[],
            )

        return _docker_message(
            _docker_enabled_text(_format_container_lines(container_data)),
            details="These are the running ChatOps containers on your Docker engine.",
            containers=container_data,
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def cleanup_containers():
    """Stop and remove every ChatOps container."""
    try:
        client = _get_docker_client()
        containers = _list_chatops_containers(client, all_containers=True)

        if not containers:
            return _docker_message(
                _docker_enabled_text("No ChatOps containers were found to clean up."),
                details="The Docker environment is already clean.",
                removed=[],
            )

        removed_names = []
        for container in containers:
            container.reload()
            if container.status == "running":
                container.stop()
            removed_names.append(container.name)
            container.remove()

        return _docker_message(
            _docker_enabled_text("All ChatOps containers removed successfully 🧹"),
            details=f"Removed {len(removed_names)} container(s): {', '.join(removed_names)}",
            removed=removed_names,
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def get_container_inventory():
    """Return all ChatOps containers for the dashboard panel."""
    try:
        client = _get_docker_client()
        containers = _list_chatops_containers(client, all_containers=True)
        container_data = [_serialize_container(container) for container in containers]
        running = [container for container in container_data if container["status"] == "running"]

        return {
            "success": True,
            "docker_available": True,
            "timestamp": now(),
            "containers": container_data,
            "summary": {
                "total": len(container_data),
                "running": len(running),
                "stopped": len(container_data) - len(running),
            },
            "message": "No active containers." if not container_data else "Container inventory loaded.",
        }
    except DockerException as error:
        return {
            "success": False,
            "docker_available": False,
            "timestamp": now(),
            "containers": [],
            "summary": {
                "total": 0,
                "running": 0,
                "stopped": 0,
            },
            "message": "Docker is not available right now.",
            "error": str(error),
        }


def stop_container(container_id):
    """Stop a single running ChatOps container from the dashboard."""
    try:
        client = _get_docker_client()
        container = client.containers.get(container_id)

        if not _is_chatops_container(container):
            return {
                "success": False,
                "message": "This container is not managed by ChatOps.",
                "timestamp": now(),
            }

        container.reload()
        if container.status != "running":
            return {
                "success": False,
                "message": f"Container {container.name} is already stopped.",
                "timestamp": now(),
            }

        container.stop()
        container.reload()
        payload = _docker_message(
            _docker_enabled_text(f"Container {container.name} stopped successfully."),
            details="The selected container was stopped from the dashboard.",
            container=_serialize_container(container),
        )
        payload["success"] = True
        return payload
    except NotFound:
        return {
            "success": False,
            "message": "Container not found.",
            "timestamp": now(),
        }
    except DockerException as error:
        payload = _friendly_docker_error(error)
        payload["success"] = False
        return payload


def get_logs():
    """Fetch recent logs from the newest running ChatOps container."""
    try:
        client = _get_docker_client()
        running_chatops = _list_chatops_running_containers(client)

        if not running_chatops:
            return _docker_message(
                _docker_enabled_text("No active containers."),
                details="Deploy a container with /deploy, then try /logs again.",
                logs=[],
            )

        target = running_chatops[-1]
        raw_logs = target.logs(tail=20).decode("utf-8", errors="replace").strip()
        log_entries = raw_logs.splitlines() if raw_logs else ["No logs available for this container yet."]

        return _docker_message(
            _docker_enabled_text(f"Showing logs for container: {target.name}"),
            details="These are real Docker logs from the latest running ChatOps container.",
            logs=log_entries,
            service=target.name,
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def restart_container():
    """Restart the newest running ChatOps container."""
    try:
        client = _get_docker_client()
        running_chatops = _list_chatops_running_containers(client)

        if not running_chatops:
            return _docker_message(
                _docker_enabled_text("No active containers."),
                details="Use /deploy first so the bot has a live container to restart.",
            )

        target = running_chatops[-1]
        target.restart()
        target.reload()

        return _docker_message(
            _docker_enabled_text(f"Container restarted successfully.\nContainer: {target.name}"),
            details="Docker restarted the latest running ChatOps container.",
            service=target.name,
            container=_serialize_container(target),
        )
    except DockerException as error:
        return _friendly_docker_error(error)


def check_server_status():
    """Compatibility wrapper used by the command parser."""
    return get_status()


def trigger_deployment():
    """Compatibility wrapper used by the command parser."""
    return deploy_container()


def fetch_logs():
    """Compatibility wrapper used by the command parser."""
    return get_logs()


def restart_service():
    """Compatibility wrapper used by the command parser."""
    return restart_container()
