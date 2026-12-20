# AI Creative Studio — Video Editing & Script Intelligence

A unified, full-stack multimedia post-production and narrative continuity platform powered by **React**, **TypeScript**, **Express**, **WebSockets**, **PostgreSQL (Drizzle ORM)**, **Firebase Authentication**, **FFmpeg/FFprobe**, and **Google Gemini AI**.

---

## Key Workspaces & Capabilities

### Workspace A — AI Professional Video Studio & Multicam Editor
- **Media Library & AI Inventory**: Multi-file drag-and-drop upload (`MP4`, `MOV`, `WebM`, `MP3`, `WAV`, `AAC`, `M4A`, `JPG`, `PNG`, `WebP`) with upload progress, cancellation, retry, folder organization, FFprobe metadata extraction, JPEG thumbnail generation, audio waveform peak extraction, silence detection, and Gemini multimodal scene/speech analysis.
- **Nonlinear Video Studio**: Multi-track timeline (`Video`, `Overlay/Titles`, `Subtitles`, `Audio`) with clip drag-and-drop, edge trimming, playhead splitting, ripple delete, copy/paste, snapping, track mute/lock, zoom, undo/redo, autosave, live composite preview (`16:9`, `9:16`, `1:1`), color correction, transforms, audio fades, and keyboard shortcuts (`Space`, `S`, `Delete`, `Ctrl+Z`, `Ctrl+Y`).
- **Multicam Editor**: Unlimited camera angle grid preview with synchronized playback, automatic audio waveform cross-correlation sync, manual offset trimming, primary external microphone selection, and AI speaker-driven camera switching cut sheets.
- **Real FFmpeg Rendering & Export**: Renders actual multi-track timelines to `MP4` or `WebM` (`720p`, `1080p`, `4K`, custom dimensions; `16:9`, `9:16`, `1:1`) with live WebSocket progress tracking, cancellation, retry, FFprobe Quality Assurance checks, and direct file download.

### Workspace B — AI Script Continuity Intelligence (RAG)
- **Multi-Format Script Ingestion**: Upload `.txt`, `.pdf`, `.docx`, or `.json` scripts organized by season and episode.
- **Semantic Indexing & Scene Extraction**: Parses scenes, characters, locations, props/objects, timeline markers, and dialogue, generating vector embeddings (`gemini-embedding-2`) stored in PostgreSQL.
- **Contradiction Detection**: Scans across episodes for character, knowledge, object/prop, dialogue, timeline, location, and storyline inconsistencies—distinguishing confirmed contradictions from possible review items with exact scene quotes and correction suggestions.
- **Evidence-Based RAG Assistant**: Ask natural-language continuity questions and receive answers grounded in retrieved scenes with episode/scene citations.

### Unified AI Multi-Agent System
- Coordinated **Project Manager Agent** orchestrating specialized agents (**Media Analysis**, **Audio Synchronization**, **Multicam Editing**, **Video Editing**, **Audio Enhancement**, **Subtitle**, **Quality Assurance**, **Script Intelligence**, and **Export**) with editable approval plans and execution logs.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Lucide Icons
- **Backend**: Node.js, Express, `ws` (WebSockets), Multer
- **Database & ORM**: PostgreSQL (Cloud SQL) with Drizzle ORM (`drizzle-orm`, `drizzle-kit`, `pg`)
- **Authentication**: Firebase Auth (Google Sign-In) + `firebase-admin` token verification
- **Media Processing**: `ffmpeg` & `ffprobe`
- **Document Parsing**: `mammoth` (DOCX), `pdfjs-dist` (PDF)
- **AI SDK**: `@google/genai` (`gemini-4-hydrogen`, `gemini-3.5-transcribe`, `gemini-embedding-2`)

---

## Project Structure

```text
├── server.ts                       # Express API, WebSocket hub, Multer uploads, Vite integration
├── drizzle.config / src/db/
│   ├── schema.ts                   # Normalized PostgreSQL schema (13 tables)
│   ├── drizzle.config.ts           # Drizzle Kit configuration
│   ├── index.ts                    # pg.Pool connection manager
│   └── users.ts                    # Atomic user upsert & settings queries
├── src/
│   ├── server/
│   │   ├── mediaEngine.ts          # FFprobe metadata, thumbnails, waveforms, silence & NCC audio sync
│   │   ├── renderEngine.ts         # FFmpeg nonlinear timeline filtergraph renderer & QA verification
│   │   ├── scriptParser.ts         # TXT/JSON/DOCX/PDF text extraction & cosine similarity
│   │   └── gemini.ts               # Multi-agent orchestrator, multimodal analysis & RAG pipeline
│   ├── components/
│   │   ├── DashboardView.tsx
│   │   ├── MediaLibraryView.tsx
│   │   ├── VideoStudioView.tsx
│   │   ├── MulticamView.tsx
│   │   ├── ScriptIntelligenceView.tsx
│   │   ├── AiStudioAssistantView.tsx
│   │   └── ExportsAndProjectsView.tsx
│   ├── lib/
│   │   ├── firebase.ts             # Client Firebase Auth + authFetch
│   │   └── firebase-admin.ts       # Server Firebase Admin verifier
│   ├── middleware/auth.ts          # Express Bearer/Query token middleware
│   ├── types/studio.ts             # Shared TypeScript interfaces
│   └── App.tsx                     # Root application shell
└── package.json
```

---

## Environment Variables

Configure the following environment variables in `.env` (never commit secrets):

```env
GEMINI_API_KEY="your_gemini_api_key"
APP_URL="http://localhost:3000"

# PostgreSQL Connection Parameters
SQL_HOST="127.0.0.1"
SQL_USER="your_db_user"
SQL_PASSWORD="your_db_password"
SQL_DB_NAME="your_database_name"
SQL_ADMIN_USER="your_admin_user"
SQL_ADMIN_PASSWORD="your_admin_password"
```

---

## Prerequisites & Local Setup

1. **System Dependencies**: Ensure **Node.js 20+** and **FFmpeg / FFprobe** are installed and available on your `PATH`:
   ```bash
   ffmpeg -version
   ffprobe -version
   ```
2. **Install npm Dependencies**:
   ```bash
   npm install
   ```
3. **Push Database Schema**:
   ```bash
   npx drizzle-kit push --config=src/db/drizzle.config.ts
   ```
4. **Run Development Server**:
   ```bash
   npm run dev
   ```
   The app runs on `http://localhost:3000`.

5. **Production Build & Start**:
   ```bash
   npm run build
   npm run start
   ```

---

## Quick Start Inside the App

1. Sign in with Google.
2. Open the **Dashboard** and click **Load Sample Studio Kit** to generate playable camera footage, an external microphone WAV track, and multi-episode scripts automatically—or upload your own media and scripts.
3. Explore **Multicam Editor** to run audio waveform sync & AI camera switching, **Video Studio** to fine-tune the timeline, **Export History** to render and download an MP4, and **Script Intelligence** to audit continuity contradictions.
