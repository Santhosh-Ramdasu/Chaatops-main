import socket
from pathlib import Path

# pyrefly: ignore [missing-import]
from flask import Flask, send_from_directory

from routes.chat import chat_bp


BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"


def find_available_port(start_port=5000, max_port=5050):
    """Find a free local port starting at `start_port`."""
    for port in range(start_port, max_port + 1):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("No available port found between 5000 and 5050.")


app = Flask(__name__)
app.register_blueprint(chat_bp, url_prefix="/api")


@app.route("/")
def home():
    """Serve the main chat interface."""
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.route("/images")
def images_page():
    """Serve the main interface with the images view preselected."""
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.route("/<path:filename>")
def static_files(filename):
    """Serve frontend assets like CSS, JS, and preview files."""
    return send_from_directory(FRONTEND_DIR, filename)


if __name__ == "__main__":
    port = find_available_port()
    print(f"Starting Flask app on http://127.0.0.1:{port}")
    app.run(debug=False, use_reloader=False, port=port)

