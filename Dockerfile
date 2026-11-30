FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 vhub \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin vhub \
    && mkdir -p /data /media \
    && chown vhub:vhub /data
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY vhub/ vhub/
COPY gunicorn.conf.py .
USER 10001:10001
EXPOSE 12645
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:12645/healthz', timeout=3)" || exit 1
CMD ["gunicorn", "--config", "gunicorn.conf.py", "vhub.app:create_app()"]
