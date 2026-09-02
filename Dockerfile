# Python 3.12 rather than 3.14: grpcio (a Firestore dependency) ships reliable
# wheels here, and a game about real infrastructure should not fall over on a
# source build.
FROM python:3.12-slim

WORKDIR /app

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend/ ./backend/
COPY frontend/ ./frontend/

ENV PYTHONUNBUFFERED=1

# Cloud Run sends traffic to $PORT (8080 by default) and the listener must be on
# 0.0.0.0, not localhost. One worker on purpose: the REACTOR room teaches that one
# container instance is one identity, and a second worker would blur that.
EXPOSE 8080
CMD ["sh", "-c", "uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1"]
