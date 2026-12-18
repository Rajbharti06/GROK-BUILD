# Supplier call prototype

This earlier experiment compares quotes for a purchase request. The [Dispatch café workspace](../README.md) runs independently.

Enter **2,000 printed shipping boxes in Vienna by Friday** in the [dashboard](../web/index.html). Grok turns the request into a specification. Apify finds local suppliers on Google Maps and Olostep checks their websites for products, minimum orders and delivery areas.

The demo can run three conversations in parallel. Teammates play the suppliers and join by link. A Mazed Percept-1 worker introduces itself as an AI assistant, asks about price, stock and delivery, negotiates once and can discuss a sample shown on camera. The dashboard compares the quotes and displays Grok's recommendation. No phone numbers are dialled.

## Run locally

Run these PowerShell commands from the repository root. Start with a clean environment and leave provider credentials unset for a simulated run.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
Set-Location backend
..\.venv\Scripts\python.exe -m uvicorn main:app --port 8000
```

Open the [dashboard](http://127.0.0.1:8000), submit the request with **Go**, then follow the agent log and quote table. FastAPI stores jobs in memory.

| Configuration in the root `.env` | Behavior |
| --- | --- |
| Missing `XAI_API_KEY` | A fixed plan finds suppliers and selects the cheapest quote. |
| `MOCK_SUPPLIERS=1` or missing `APIFY_TOKEN` | Reads [sample suppliers](demo/suppliers.json). A successful live Apify search can refresh this file. |
| `OLOSTEP_API_KEY` set | Enables website research, including for saved suppliers with websites. |
| `SIMULATE_CALLS=1` or incomplete LiveKit credentials | Scripted quotes arrive without a caller worker. |

## Live voice and video demo

Use consenting teammates or judges as suppliers. Configure `MAZED_API_KEY`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and `BACKEND_URL`. Set `SIMULATE_CALLS=0` and choose a private `WEBHOOK_SECRET` shared by the backend and worker. Restart the backend after changes.

In another terminal at the repository root, start the worker.

```powershell
Set-Location backend
..\.venv\Scripts\python.exe caller_agent.py dev
```

If Windows blocks native DLLs, the worker can also run on Linux, macOS or Docker. Run the Docker commands from the repository root.

```powershell
docker build -f Dockerfile.caller -t dispatch-caller .
docker run --rm --env-file .env -e BACKEND_URL=http://host.docker.internal:8000 dispatch-caller
```

For phones, use an HTTPS address for microphone and camera access. A temporary tunnel exposes the entire demo server. Use sample data and close it after the session.

```powershell
cloudflared tunnel --url http://localhost:8000
```

Set `PUBLIC_BASE_URL` to the tunnel URL, restart FastAPI, and submit a new request. Each participant opens their supplier link.

## How a quote reaches the dashboard

1. The dashboard creates a job with `POST /jobs` and listens to `/events`.
2. [The planner](agent.py) runs the research tools and [starts calls](calls.py). Each supplier gets a LiveKit room and a `/call/<job>/<supplier>` link.
3. [The caller](caller_agent.py) sends the confirmed quote to `POST /webhook/quote`. The [backend](main.py) streams the updates and the final recommendation.
