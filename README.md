# ChatOps Bot for DevOps

ChatOps Bot for DevOps is now a mini Docker dashboard built with Flask, the Python Docker SDK, and a chat-style frontend. Users can deploy multiple nginx containers, inspect running services, stream logs, restart containers, clean up all ChatOps containers, and monitor everything from a live container panel.

## Features

- Multi-container Docker deployment with unique names and ports
- Chat commands for `/status`, `/deploy`, `/list`, `/logs`, `/restart`, and `/cleanup`
- Live containers dashboard powered by `GET /api/containers`
- Auto-refreshing container cards every 5 seconds
- One-click stop action for running containers
- Friendly Docker error handling for daemon issues, no containers, and port conflicts

## Project Structure

```text
ChatOps/
├── backend/
│   ├── app.py
│   ├── routes/
│   │   └── chat.py
│   └── services/
│       ├── command_parser.py
│       └── devops.py
├── frontend/
│   ├── index.html
│   ├── script.js
│   ├── style.css
│   └── ui-preview.svg
├── requirements.txt
└── README.md
```

## Commands

- `/status` shows total containers, running containers, and Docker version
- `/deploy` creates a new container like `chatops-nginx-1`, `chatops-nginx-2`, and maps ports from `8080` upward
- `/list` lists running ChatOps containers with status and port
- `/logs` shows logs from the latest running ChatOps container
- `/restart` restarts the latest running ChatOps container
- `/cleanup` stops and removes all ChatOps containers

## API Endpoints

- `POST /api/chat`
- `GET /api/containers`
- `POST /api/containers/<container_id>/stop`

## Step-By-Step Run Instructions

1. Make sure Docker Desktop or the Docker daemon is installed and running.

```bash
docker --version
docker ps
```

2. Create and activate a Python virtual environment.

```bash
python3 -m venv .venv
source .venv/bin/activate
```

3. Install the project dependencies.

```bash
pip install -r requirements.txt
```

4. Start the Flask app.

```bash
python3 backend/app.py
```

5. Open the dashboard in your browser.

[http://127.0.0.1:5000](http://127.0.0.1:5000)

## Demo Flow

1. Run `/status` to confirm Docker is connected.
2. Run `/deploy` two or three times to create multiple nginx containers.
3. Run `/list` to see the running container inventory in chat.
4. Watch the containers panel update automatically every 5 seconds.
5. Use `/cleanup` or the per-container stop buttons to manage the environment.

## Example Deployment Result

```text
Docker Mode Enabled 🚀
Container chatops-nginx-2 deployed at http://localhost:8081 🚀
```

## Backend Notes

- `backend/services/devops.py` contains the Docker SDK integration and container orchestration logic.
- `backend/routes/chat.py` exposes the chat and container APIs.
- `frontend/script.js` updates the chat UI and live containers panel.

## UI Preview

- [ui-preview.svg](/Users/santhoshramdasu/Documents/Chaatops/frontend/ui-preview.svg)
