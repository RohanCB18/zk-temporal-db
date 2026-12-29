#!/usr/bin/env bash
set -euo pipefail

# ZK-TemporalDB macOS launcher
# Starts Docker Compose (Postgres, MongoDB, Neo4j, zk-service, API, Web),
# waits for services to be ready, and opens the Web UI, Neo4j Browser, and API docs.
#
# Usage:
#   ./start.sh           # start stack and open browser tabs
#   ./start.sh --build   # rebuild images before starting
#   ./start.sh --no-open # start stack without opening browser tabs
#   ./start.sh --stop    # stop all services (docker compose down)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

BUILD_FLAG=""
OPEN_URLS=true
STOP_STACK=false

for arg in "$@"; do
  case "$arg" in
    --build)
      BUILD_FLAG="--build"
      ;;
    --no-open)
      OPEN_URLS=false
      ;;
    --stop)
      STOP_STACK=true
      ;;
    -h|--help)
      echo "Usage: ./start.sh [--build] [--no-open] [--stop]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg"
      echo "Usage: ./start.sh [--build] [--no-open] [--stop]"
      exit 1
      ;;
  esac
done

if [ "$STOP_STACK" = true ]; then
  echo "Stopping ZK-TemporalDB stack..."
  if ! docker info >/dev/null 2>&1; then
    echo "Docker daemon is not running; nothing to stop."
    exit 0
  fi
  docker compose down
  echo "All ZK-TemporalDB services stopped."
  exit 0
fi

# 1. Ensure .env exists
if [ ! -f .env ]; then
  if [ -f .env.example ]; then
    echo "Creating .env from .env.example..."
    cp .env.example .env
  else
    echo "Warning: .env and .env.example not found; using docker-compose defaults."
  fi
fi

# 2. Ensure Docker Desktop is running
if ! docker info >/dev/null 2>&1; then
  echo "Docker daemon is not running. Launching Docker Desktop..."
  open -a Docker
  echo -n "Waiting for Docker to be ready"
  for _ in $(seq 1 90); do
    if docker info >/dev/null 2>&1; then
      echo " ready!"
      break
    fi
    echo -n "."
    sleep 2
  done
  if ! docker info >/dev/null 2>&1; then
    echo ""
    echo "Error: Docker did not start within 180s. Please open Docker Desktop manually and retry."
    exit 1
  fi
fi

# 3. Start Docker Compose stack (postgres, mongo, neo4j, zk-service, api, web)
echo "Starting ZK-TemporalDB Docker Compose stack..."
if [ -n "$BUILD_FLAG" ]; then
  docker compose up -d --build
else
  docker compose up -d
fi

# 4. Wait for services to become reachable
wait_for_http() {
  local name="$1"
  local url="$2"
  local max_wait="${3:-90}"
  echo -n "Waiting for $name ($url)"
  for _ in $(seq 1 "$max_wait"); do
    if curl -fsS -o /dev/null "$url" 2>/dev/null; then
      echo " up!"
      return 0
    fi
    echo -n "."
    sleep 2
  done
  echo " timed out (check: docker compose logs $name)"
  return 1
}

wait_for_port() {
  local name="$1"
  local host="$2"
  local port="$3"
  local max_wait="${4:-60}"
  echo -n "Waiting for $name ($host:$port)"
  for _ in $(seq 1 "$max_wait"); do
    if nc -z "$host" "$port" >/dev/null 2>&1; then
      echo " up!"
      return 0
    fi
    echo -n "."
    sleep 1
  done
  echo " timed out (check: docker compose logs $name)"
  return 1
}

wait_for_port "PostgreSQL" "localhost" 5544 60
wait_for_port "MongoDB"    "localhost" 27018 60
wait_for_http "Neo4j"      "http://localhost:7474" 90
wait_for_http "zk-service" "http://localhost:7000/health" 60
wait_for_http "API"        "http://localhost:8100/docs" 60
wait_for_http "Web UI"     "http://localhost:8090" 60

# 5. Open browser / GUI tools
if [ "$OPEN_URLS" = true ]; then
  if [ ! -d "/Applications/MongoDB Compass.app" ] && command -v brew >/dev/null 2>&1; then
    echo "MongoDB Compass not found. Installing via Homebrew..."
    brew install --cask mongodb-compass
  fi

  if [ ! -d "/Applications/pgAdmin 4.app" ] && command -v brew >/dev/null 2>&1; then
    echo "pgAdmin 4 (PostgreSQL GUI) not found. Installing via Homebrew..."
    brew install --cask pgadmin4
  fi

  echo "Opening Neo4j Browser, API Docs, ZK-TemporalDB Dashboard, MongoDB Compass, and pgAdmin 4..."
  open "http://localhost:7474"
  open "http://localhost:8100/docs"
  open "http://localhost:8090"

  if [ -d "/Applications/MongoDB Compass.app" ]; then
    open -a "MongoDB Compass" "mongodb://localhost:27018"
  else
    echo "Note: MongoDB Compass.app not found. Install with: brew install --cask mongodb-compass"
  fi

  if [ -d "/Applications/pgAdmin 4.app" ]; then
    open -a "pgAdmin 4"
  else
    echo "Note: pgAdmin 4.app not found. Install with: brew install --cask pgadmin4"
    echo "Or open psql via Docker: docker compose exec postgres psql -U ztdb -d ztdb"
  fi
fi

echo ""
echo "============================================================"
echo "  ZK-TemporalDB is running"
echo "============================================================"
echo "  Web Dashboard   : http://localhost:8090"
echo "  Auditor Portal  : http://localhost:8090/audit"
echo "  API Swagger UI  : http://localhost:8100/docs"
echo "  Neo4j Browser   : http://localhost:7474  (neo4j / ztdb-neo4j)"
echo "  Neo4j Bolt      : bolt://localhost:7687"
echo "  MongoDB URI     : mongodb://localhost:27018"
echo "  Mongo Shell     : docker compose exec mongo mongosh"
echo "  PostgreSQL      : postgresql://ztdb:ztdb@localhost:5544/ztdb"
echo "  PostgreSQL Shell: docker compose exec postgres psql -U ztdb -d ztdb"
echo "  zk-service      : http://localhost:7000/health"
echo "------------------------------------------------------------"
echo "  Stop stack      : ./start.sh --stop  (or: docker compose down)"
echo "  View logs       : docker compose logs -f"
echo "============================================================"
