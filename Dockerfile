FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl nodejs ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir websockets==16.0
WORKDIR /app
COPY . .
RUN mkdir -p web && cp panel.html panel.css panel.js api_panel.js auto_scan.js chart_history.js dynamic_sr.js outcomes.js power_paper.js web/
ENV PYTHONUNBUFFERED=1
CMD ["python","cloud.py"]
