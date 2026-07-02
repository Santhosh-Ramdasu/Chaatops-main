from services.devops import (
    check_server_status,
    cleanup_containers,
    execute_compose,
    fetch_logs,
    get_container_stats,
    get_system_health,
    inspect_container,
    list_containers,
    list_images,
    restart_service,
    trigger_deployment,
)


COMMAND_SUGGESTIONS = [
    "/status",
    "/deploy",
    "/list",
    "/logs",
    "/restart",
    "/cleanup",
    "/inspect",
    "/images",
    "/stats",
    "/compose up",
]


def process_message(message):
    """Map slash commands to Docker-backed DevOps actions."""
    message = message.strip()
    parts = message.split()
    command = parts[0].lower() if parts else ""
    command_key = message

    handlers = {
        "/status": ("status", check_server_status),
        "/deploy": ("deploy", trigger_deployment),
        "/list": ("list", list_containers),
        "/logs": ("logs", fetch_logs),
        "/restart": ("restart", restart_service),
        "/cleanup": ("cleanup", cleanup_containers),
        "/health": ("health", get_system_health),
        "/inspect": ("inspect", lambda: inspect_container(" ".join(parts[1:]).strip() if len(parts) > 1 else None)),
        "/images": ("images", list_images),
        "/stats": ("stats", lambda: get_container_stats(" ".join(parts[1:]).strip() if len(parts) > 1 else None)),
    }

    if command == "/compose":
        if len(parts) < 2 or parts[1].lower() not in {"up", "down", "restart"}:
            return {
                "success": False,
                "command": command_key,
                "response_type": "error",
                "message": "Use /compose up, /compose down, or /compose restart.",
                "suggestions": COMMAND_SUGGESTIONS,
            }
        response_type = "compose"
        response_payload = execute_compose(parts[1].lower())
        return {
            "success": True,
            "command": command_key,
            "response_type": response_type,
            "message": response_payload["text"],
            "data": response_payload,
            "suggestions": COMMAND_SUGGESTIONS,
        }

    if command not in handlers:
        return {
            "success": False,
            "command": command_key,
            "response_type": "error",
            "message": (
                "Invalid command. Try /status, /deploy, /list, /logs, /restart, /cleanup, /inspect, /images, /stats, or /compose up."
            ),
            "suggestions": COMMAND_SUGGESTIONS,
        }

    response_type, handler = handlers[command]
    response_payload = handler()

    return {
        "success": True,
        "command": command_key,
        "response_type": response_type,
        "message": response_payload["text"],
        "data": response_payload,
        "suggestions": COMMAND_SUGGESTIONS,
    }
