FROM node:24-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --maxsockets=10 --fetch-retries=2 --fetch-timeout=120000
COPY index.html vite.config.ts tsconfig.json tailwind.config.js postcss.config.js ./
COPY src ./src
COPY public ./public
RUN npm run build

FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/app/backend
WORKDIR /app
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt
COPY backend/app /app/backend/app
COPY --from=frontend /build/dist /app/frontend
RUN groupadd --gid 10001 forentrace && useradd --uid 10001 --gid 10001 --no-create-home forentrace && mkdir /data && chown forentrace:forentrace /data
ENV FRONTEND_DIR=/app/frontend SEED_DEMO_DATA=false SECURE_COOKIES=true CORS_ORIGINS=[] AUTH_DATABASE=/data/auth.sqlite3 CUSTODY_DATABASE=/data/custody.sqlite3 LIVE_EVIDENCE_DIR=/data/evidence EVIDENCE_VAULT_DIR=/data/legacy ANALYSIS_ARTIFACTS_DIR=/data/analysis
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
