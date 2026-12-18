import React, { useState } from 'react';
import {
  Bot,
  Check,
  Play,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AiConversationMessage,
  AiTaskRecord,
  EditingPlanStep,
  NavTab,
  TimelineState,
} from '../types/studio.ts';

interface AiStudioAssistantViewProps {
  projectId: number;
  mode: 'ai-editor' | 'ai-assistant';
  messages: AiConversationMessage[];
  tasks: AiTaskRecord[];
  authFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRefreshAi: () => Promise<void>;
  onTimelineExecuted: (timeline: TimelineState) => void;
  onNavigate: (tab: NavTab) => void;
  onOpenExport: () => void;
}

const VIDEO_PROMPTS = [
  'Edit all uploaded clips into one professional video with smooth transitions',
  'Synchronize all camera footage using the original audio and use the external mic as main audio',
  'Remove unnecessary silent pauses and balance the audio',
  'Select the best camera angle during conversations and add subtitles',
  'Create an introduction and ending, improve visual consistency, and prepare 1080p export',
  'Make a 9:16 vertical social-media highlight version',
];

const SCRIPT_PROMPTS = [
  'Check character continuity and knowledge inconsistencies across episodes',
  'Find all timeline conflicts and prop errors in the scripts',
];

export const AiStudioAssistantView: React.FC<AiStudioAssistantViewProps> = ({
  projectId,
  mode,
  messages,
  tasks,
  authFetch,
  onRefreshAi,
  onTimelineExecuted,
  onNavigate,
  onOpenExport,
}) => {
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [executingId, setExecutingId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [editableStepsByTask, setEditableStepsByTask] = useState<Record<number, EditingPlanStep[]>>({});

  const submitInstruction = async (text?: string) => {
    const prompt = (text ?? input).trim();
    if (!prompt) return;
    if (!text) setInput('');
    setErrorMsg('');
    setSending(true);
    try {
      const res = await authFetch(`/api/projects/${projectId}/ai/instruct`, {
        method: 'POST',
        body: JSON.stringify({
          instruction: prompt,
          workspace: mode === 'ai-editor' ? 'video' : 'assistant',
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Instruction failed');
      await onRefreshAi();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI request failed');
    } finally {
      setSending(false);
    }
  };

  const executePlan = async (task: AiTaskRecord) => {
    setErrorMsg('');
    setExecutingId(task.id);
    try {
      const steps = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
      const res = await authFetch(`/api/ai/tasks/${task.id}/execute`, {
        method: 'POST',
        body: JSON.stringify({ steps }),
      });
      const data = (await res.json()) as {
        timeline?: TimelineState;
        requestedExport?: { resolution: string; aspectRatio: string } | null;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Plan execution failed');
      if (data.timeline) onTimelineExecuted(data.timeline);
      await onRefreshAi();
      if (data.requestedExport) {
        onOpenExport();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Execution failed');
    } finally {
      setExecutingId(null);
    }
  };

  const removePlanStep = (task: AiTaskRecord, stepId: string) => {
    const base = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
    setEditableStepsByTask((prev) => ({
      ...prev,
      [task.id]: base.filter((s) => s.id !== stepId),
    }));
  };

  const quickPrompts = mode === 'ai-editor' ? VIDEO_PROMPTS : [...VIDEO_PROMPTS.slice(0, 3), ...SCRIPT_PROMPTS];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#F1F5F9]">
            {mode === 'ai-editor' ? 'AI Auto Editor' : 'Unified AI Studio Assistant'}
          </h1>
          <p className="text-xs text-[#94A3B8] mt-1">
            {mode === 'ai-editor'
              ? 'Describe your desired edit in plain language. The Project Manager Agent inspects your assets, builds an editable plan, and executes real timeline operations.'
              : 'Project-aware multi-agent orchestrator routing across Video Editing, Multicam Sync, Subtitles, QA, and Script Continuity.'}
          </p>
        </div>

        <button
          onClick={() => onNavigate('video-studio')}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#191E29] hover:bg-[#232A3B] border border-[#2B3345] text-xs font-medium text-[#E6EAF0] cursor-pointer"
        >
          <Play className="w-3.5 h-3.5 text-amber-400" />
          Open Video Timeline
        </button>
      </div>

      {errorMsg && (
        <div className="px-4 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Quick Prompt Chips */}
      <div className="flex flex-wrap gap-2">
        {quickPrompts.map((p) => (
          <button
            key={p}
            onClick={() => void submitInstruction(p)}
            disabled={sending}
            className="px-3 py-1.5 rounded-lg bg-[#11141B] hover:bg-[#191E29] border border-[#232836] text-xs text-[#CBD5E1] transition-colors cursor-pointer text-left"
          >
            {p}
          </button>
        ))}
      </div>

      {/* Main Split: Conversation & Input | Editable Execution Plans & Agent Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Conversation Panel */}
        <div className="lg:col-span-6 rounded-xl bg-[#11141B] border border-[#232836] flex flex-col h-[540px]">
          <div className="px-4 py-3 border-b border-[#1E2330] flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <Bot className="w-4 h-4 text-amber-400" />
            <span>Project Manager Agent Console</span>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.length === 0 ? (
              <div className="text-center py-12 text-xs text-[#64748B]">
                Ask a question or submit an editing instruction below to coordinate specialized AI agents.
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`p-3.5 rounded-xl text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-[#191E29] border border-[#2B3345] text-[#F1F5F9] ml-8'
                      : 'bg-[#0D1016] border border-[#1E2330] text-[#E6EAF0] mr-6'
                  }`}
                >
                  <p className="text-[11px] font-mono text-amber-400 mb-1">
                    {m.role === 'user' ? 'You' : m.agentUsed}
                  </p>
                  <p className="whitespace-pre-wrap text-xs sm:text-sm">{m.content}</p>
                </div>
              ))
            )}
          </div>

          <div className="p-3 border-t border-[#1E2330] flex gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitInstruction();
              }}
              placeholder="Tell the studio what to edit, sync, subtitle, or check..."
              className="flex-1 px-3.5 py-2.5 rounded-lg bg-[#0B0D11] border border-[#232836] text-sm text-[#E6EAF0] focus:outline-none focus:border-amber-500"
            />
            <button
              onClick={() => void submitInstruction()}
              disabled={sending || !input.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold disabled:opacity-40 cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              {sending ? 'Planning...' : 'Send'}
            </button>
          </div>
        </div>

        {/* Editable Plans & Multi-Agent Logs */}
        <div className="lg:col-span-6 space-y-4 max-h-[540px] overflow-y-auto pr-1">
          {tasks.length === 0 ? (
            <div className="p-8 rounded-xl bg-[#11141B] border border-[#232836] text-center text-xs text-[#94A3B8]">
              Actionable editing plans appear here for your review and approval before modifying the timeline.
            </div>
          ) : (
            tasks.map((task) => {
              const steps = editableStepsByTask[task.id] ?? task.planJson?.steps ?? [];
              const isCompleted = task.status === 'completed';
              return (
                <div
                  key={task.id}
                  className="rounded-xl bg-[#11141B] border border-[#232836] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3 border-b border-[#1E2330] pb-3">
                    <div>
                      <p className="text-[11px] font-mono text-amber-400">
                        {task.agentName} · {task.status.toUpperCase()}
                      </p>
                      <p className="text-sm font-semibold text-[#F1F5F9] mt-0.5">
                        {task.planJson?.summary || task.instruction}
                      </p>
                    </div>
                    {!isCompleted && steps.length > 0 && (
                      <button
                        onClick={() => void executePlan(task)}
                        disabled={executingId === task.id}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#0B0D11] text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {executingId === task.id ? 'Executing...' : 'Approve & Execute'}
                      </button>
                    )}
                  </div>

                  {/* Plan Steps */}
                  <div className="space-y-2">
                    {steps.map((step, i) => (
                      <div
                        key={step.id}
                        className="p-2.5 rounded-lg bg-[#0D1016] border border-[#1E2330] flex items-start justify-between gap-2 text-xs"
                      >
                        <div>
                          <p className="font-mono text-[11px] text-amber-400">
                            {i + 1}. {step.agent} · {step.action}
                          </p>
                          <p className="text-[#E6EAF0] mt-0.5">{step.description}</p>
                        </div>
                        {!isCompleted && (
                          <button
                            onClick={() => removePlanStep(task, step.id)}
                            className="p-1 text-[#64748B] hover:text-red-400 cursor-pointer shrink-0"
                            title="Remove step"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Agent Execution Logs */}
                  {task.logsJson?.length > 0 && (
                    <div className="pt-2 border-t border-[#1E2330] space-y-1">
                      <p className="text-[11px] font-semibold text-[#94A3B8]">Execution Verification Logs</p>
                      {task.logsJson.map((log, idx) => (
                        <div key={idx} className="text-[11px] text-[#CBD5E1] flex items-start gap-1.5">
                          <Check className="w-3 h-3 text-emerald-400 mt-0.5 shrink-0" />
                          <span>
                            <span className="font-mono text-[#94A3B8]">{log.agent}:</span> {log.detail}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
