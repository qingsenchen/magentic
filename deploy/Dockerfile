FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 shapemove
WORKDIR /app
COPY pyproject.toml README.md LICENSE ./
COPY studio ./studio
RUN pip install --no-cache-dir . && mkdir -p /data && chown shapemove:shapemove /data
USER shapemove
ENV PYTHONUNBUFFERED=1 PYTHONUTF8=1 STORY_DATA_DIR=/data
EXPOSE 8189
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8189/api/health',timeout=2)"
ENTRYPOINT ["shapemove", "--host", "0.0.0.0", "--port", "8189", "--data-dir", "/data"]
CMD ["--provider", "demo"]
