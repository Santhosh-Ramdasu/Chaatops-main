from flask import Blueprint, jsonify, request

from services.command_parser import COMMAND_SUGGESTIONS, process_message
from services.devops import (
    get_container_inventory,
    get_container_stats,
    get_docker_events,
    get_system_health,
    inspect_container,
    list_images,
    stop_container,
)


chat_bp = Blueprint("chat", __name__)


@chat_bp.route("/chat", methods=["POST"])
def chat():
    """Receive a user chat message and return a bot response."""
    payload = request.get_json(silent=True) or {}
    message = (payload.get("message") or "").strip()

    if not message:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Message cannot be empty.",
                    "suggestions": COMMAND_SUGGESTIONS,
                }
            ),
            400,
        )

    result = process_message(message)
    status_code = 200 if result["success"] else 400
    return jsonify(result), status_code


@chat_bp.route("/containers", methods=["GET"])
def containers():
    """Return the current ChatOps container inventory for the dashboard panel."""
    inventory = get_container_inventory()
    status_code = 200 if inventory["success"] else 503
    return jsonify(inventory), status_code


@chat_bp.route("/containers/<container_id>/stop", methods=["POST"])
def stop_selected_container(container_id):
    """Stop a single ChatOps container from the UI."""
    result = stop_container(container_id)
    status_code = 200 if result.get("success") else 400
    return jsonify(result), status_code


@chat_bp.route("/system/health", methods=["GET"])
def system_health():
    """Expose host and Docker health metrics to the dashboard."""
    result = get_system_health()
    return jsonify(result), 200


@chat_bp.route("/containers/<container_name>/inspect", methods=["GET"])
def inspect_selected_container(container_name):
    """Return a detailed inspect payload for a specific container."""
    result = inspect_container(container_name)
    return jsonify(result), 200


@chat_bp.route("/images", methods=["GET"])
def images():
    """Return Docker image inventory data for the image panel."""
    result = list_images()
    return jsonify(result), 200


@chat_bp.route("/stats", methods=["GET"])
def stats():
    """Return live container stats for the dashboard chart."""
    result = get_container_stats()
    return jsonify(result), 200


@chat_bp.route("/events", methods=["GET"])
def events():
    """Expose recent Docker events to the dashboard notifications."""
    return jsonify({"events": get_docker_events()}), 200
