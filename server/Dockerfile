# CI Photo Time Machine — processing server (API + MCP).
#
# CPU photo and video depth. GPU reconstruction engines use a separate runtime.
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    ASSET_DIR=/data/assets \
    MODEL_WEIGHTS_DIR=/models \
    DEFAULT_ENGINE=depth-image \
    DEPTH_AUTO_ROUTE=1 \
    DEPTH_VIDEO_MAX_FRAMES=8

WORKDIR /app

# ffmpeg is used to extract frames from videos for the photogrammetry path.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml README.md ./
COPY app ./app
RUN pip install --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 torchvision==0.29.2 \
    && pip install ".[mcp,depth]"

VOLUME ["/data", "/models"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/healthz')" || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
