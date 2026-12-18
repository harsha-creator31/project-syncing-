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
├── src/db/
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
