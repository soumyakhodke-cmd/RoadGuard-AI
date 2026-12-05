"""WebSocket endpoint for report notifications."""

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.services.websocket_manager import report_connections

router = APIRouter(tags=["real-time"])


@router.websocket("/ws/reports")
async def report_updates(websocket: WebSocket) -> None:
    await report_connections.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        report_connections.disconnect(websocket)
    except Exception:
        report_connections.disconnect(websocket)
