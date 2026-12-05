# Graduation Project UI

A lightweight browser UI for exercising the real Banque Misr Internal Banking Operations Copilot API. It covers employee sign-in, grounded copilot answers and citations, request creation/editing/submission, supervisor approvals/rejections/edit-and-approve/simulated execution, document ingestion, and AI usage.

> **Educational simulation only.** Use synthetic data. This UI does not connect to production banking systems or make real financial transactions.

## Run locally

Requirements: Node.js 18 or newer, and the backend running locally.

1. Start the backend using the setup instructions in the main project README. Its default API is `http://localhost:8080`.
2. In this directory, start the UI and same-origin API proxy:

   ```powershell
   npm run dev
   ```

3. Open <http://127.0.0.1:4173>.
4. Sign in with one of the local synthetic accounts:
   - Employee: `employee1` / `Employee#123`
   - Supervisor: `supervisor1` / `Supervisor#123`

The UI proxy forwards only `/api/**` and `/actuator/health**` to the configured backend. This avoids browser CORS restrictions without enabling cross-origin access on the API. To use a different backend, set `API_TARGET` before starting the server:

```powershell
$env:API_TARGET = "http://localhost:8081"
npm run dev
```

To change the UI port, set `PORT` (default `4173`). The server listens on `127.0.0.1` only.

## Try the workflows

- **Copilot:** Ask a supported question, inspect document citations, or try the refusal suggestion.
- **Requests:** Create a draft, edit it while it is still a draft, inspect its history, then submit it for approval.
- **Approvals:** Sign in as a supervisor to review, approve, reject with a reason, or edit and approve submitted requests. Approved items appear below the queue with a button to run their simulated action; the backend prevents execution before approval or duplicate execution.
- **Knowledge base:** Ingest a PDF or Markdown document as a supervisor. Embedding ingestion needs a valid backend `GEMINI_API_KEY`; observe provider rate limits when uploading several documents.
- **AI usage:** View recent model steps, token counts, estimated costs, and correlation IDs as a supervisor.

Authorization is enforced by the backend. Hiding supervisor controls in the UI is only a usability feature, not an access-control boundary.

## Development checks

```powershell
npm run check
```
