"""Environment configuration.

Nothing here raises at import time. A half-provisioned project must still boot the
game so the lobby can show *which* system is offline -- rooms fail honestly at use
time instead of the whole ship refusing to launch.
"""

import os
from dataclasses import dataclass
from functools import lru_cache

from dotenv import load_dotenv

load_dotenv()  # no-op on Cloud Run, loads .env locally


@dataclass(frozen=True)
class Settings:
    project_id: str
    region: str
    bucket: str

    # Cloud SQL (V3 -- absent in V1, rooms report it as not provisioned)
    instance_connection_name: str
    db_user: str
    db_pass: str
    db_name: str

    # Firebase web SDK config, handed to the browser via /api/config
    firebase_api_key: str
    firebase_app_id: str
    firebase_auth_domain: str

    @property
    def sa_reactor(self) -> str:
        return self._sa("sa-reactor")

    @property
    def sa_storage(self) -> str:
        return self._sa("sa-storage")

    @property
    def sa_crewlog(self) -> str:
        return self._sa("sa-crewlog")

    @property
    def sa_admin(self) -> str:
        return self._sa("sa-admin")

    @property
    def sa_database(self) -> str:
        return self._sa("sa-database")

    @property
    def sa_bucketsmith(self) -> str:
        return self._sa("sa-bucketsmith")

    # Phase 4 decks.
    @property
    def sa_scanner(self) -> str:
        return self._sa("sa-scanner")

    @property
    def sa_tubes(self) -> str:
        return self._sa("sa-tubes")

    @property
    def sa_lookout(self) -> str:
        return self._sa("sa-lookout")

    @property
    def sa_vaultkeeper(self) -> str:
        return self._sa("sa-vaultkeeper")

    @property
    def bq_dataset(self) -> str:
        return "cc_analytics"

    def badge_sa(self, badge: str) -> str:
        return self._sa(f"sa-badge-{badge}")

    def _sa(self, name: str) -> str:
        return f"{name}@{self.project_id}.iam.gserviceaccount.com"

    @property
    def firebase(self) -> dict:
        return {
            "apiKey": self.firebase_api_key,
            "authDomain": self.firebase_auth_domain or f"{self.project_id}.firebaseapp.com",
            "projectId": self.project_id,
            "appId": self.firebase_app_id,
        }


@lru_cache
def settings() -> Settings:
    return Settings(
        project_id=os.getenv("PROJECT_ID", ""),
        region=os.getenv("REGION", "europe-west2"),
        bucket=os.getenv("BUCKET", ""),
        instance_connection_name=os.getenv("INSTANCE_CONNECTION_NAME", ""),
        db_user=os.getenv("DB_USER", ""),
        db_pass=os.getenv("DB_PASS", ""),
        db_name=os.getenv("DB_NAME", ""),
        firebase_api_key=os.getenv("FIREBASE_API_KEY", ""),
        firebase_app_id=os.getenv("FIREBASE_APP_ID", ""),
        firebase_auth_domain=os.getenv("FIREBASE_AUTH_DOMAIN", ""),
    )


# Collections the browser is allowed to read directly (public-read Firestore rules).
COLLECTIONS = {
    "leaderboard": "leaderboard",
    "crew_reports": "crew_reports",
    "reactor_instances": "reactor_instances",
}
