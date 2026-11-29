from unittest.mock import patch
from app.rooms.core import session_summary
from app import sessions


def test_failed_object_check_is_unknown_not_deleted():
    data = {"resources": {sessions.GCS_OBJECTS: ["crates/s-12345678/test.json"]}}
    with patch("app.rooms.core.sessions.get", return_value=data), \
         patch("app.rooms.core.gcs.client_as", side_effect=RuntimeError("offline")), \
         patch("app.rooms.core.settings") as settings:
        settings.return_value.bucket = "test"
        result = session_summary("s-12345678")
    assert result["data"]["resources"]["gcs_objects"][0]["still_exists"] is None
    assert not result["data"]["gcs_cleanup_verified"]
