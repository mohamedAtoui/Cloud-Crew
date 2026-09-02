"""Seed the fixed content the ADMIN deck's badges will read (or fail to read).

Run once after provisioning:  .venv/bin/python scripts/seed.py
Safe to re-run.
"""

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from google.cloud import storage  # noqa: E402

from backend.app.config import settings  # noqa: E402
from backend.app.gcp.fs import ambient_client  # noqa: E402

MANIFEST = """CARGO MANIFEST -- RESTRICTED
1x fusion core (do not shake)
4x crates, contents disputed
1x novelty mug reading GALAXY'S OKAYEST ENGINEER
0x vents. There are no vents. Stop asking.
"""

CAPTAINS_LOG = (
    "Day 41. Someone has been rewriting the storage lifecycle rules again. "
    "I have my suspicions. The intern's badge opens nothing, which is the only "
    "reason I still sleep."
)


def main() -> None:
    s = settings()
    if not s.project_id:
        sys.exit("PROJECT_ID is not set -- copy .env.example to .env first (setup.md §10)")

    client = storage.Client(project=s.project_id)
    blob = client.bucket(s.bucket).blob("admin/cargo-manifest.txt")
    blob.upload_from_string(MANIFEST, content_type="text/plain")
    print(f"wrote gs://{s.bucket}/{blob.name}")

    ambient_client().collection("admin_secrets").document("captains_log").set(
        {"text": CAPTAINS_LOG}
    )
    print("wrote admin_secrets/captains_log")


if __name__ == "__main__":
    main()
