"use client";

/** Ask a follow-up grounded only in the active meeting's cleaned transcript. */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { LoaderCircle, MessageSquare, RotateCcw, Send } from "lucide-react";
import { ApiClientError, askMeeting } from "@/lib/api";
import type { ChatMessage, ChatTurn } from "@/lib/types";
import { createId } from "@/lib/format";

const SUGGESTIONS = [
  "यस बैठकमा के निर्णय भयो?",
  "Who owns the next step?",
  "बजेटबारे के छलफल भयो?",
];

interface MeetingChatProps {
  transcript: string;
}

export default function MeetingChat({ transcript }: MeetingChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryQuestion, setRetryQuestion] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, sending]);

  const submit = async (question: string, history: ChatTurn[]) => {
    setSending(true);
    setError(null);
    try {
      const answer = await askMeeting({ transcript, history, question });
      setMessages((previous) => [
        ...previous,
        { id: createId("c"), role: "assistant", content: answer, createdAt: Date.now() },
      ]);
      setRetryQuestion(null);
    } catch (caught) {
      setError(
        caught instanceof ApiClientError
          ? caught.message
          : "Could not get an answer. Please try again.",
      );
      setRetryQuestion(question);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const handleSend = () => {
    const question = input.trim();
    if (!question || sending) return;
    const history: ChatTurn[] = messages.map(({ role, content }) => ({ role, content }));
    setMessages((previous) => [
      ...previous,
      { id: createId("c"), role: "user", content: question, createdAt: Date.now() },
    ]);
    setInput("");
    setRetryQuestion(null);
    void submit(question, history);
  };

  const handleRetry = () => {
    if (!retryQuestion || sending) return;
    const history: ChatTurn[] = messages
      .slice(0, -1)
      .map(({ role, content }) => ({ role, content }));
    void submit(retryQuestion, history);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  };

  return (
    <section aria-label="Ask this meeting" className="rounded-2xl border border-night-700 bg-night-900 p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-night-700 pb-3">
        <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-slate-100">
          <MessageSquare className="h-4 w-4 text-violet-400" aria-hidden="true" />
          Ask about this meeting
        </h2>
        <span className="text-[11px] text-slate-500">Answers use this meeting’s transcript</span>
      </div>

      <div ref={listRef} className="mt-3 max-h-80 min-h-[7rem] space-y-4 overflow-y-auto rounded-lg bg-night-850/65 p-3 sm:p-4">
        {messages.length === 0 && !sending && (
          <div className="flex min-h-20 flex-col justify-center gap-3">
            <p className="text-xs text-slate-500">Try a question, or start with one of these:</p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => {
                    setInput(suggestion);
                    inputRef.current?.focus();
                  }}
                  className="rounded-md border border-night-600 bg-night-900 px-2.5 py-1.5 text-[11px] text-slate-400 transition hover:border-indigo-500/60 hover:text-slate-200"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => (
          <div key={message.id} className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className="max-w-[90%] sm:max-w-[78%]">
              <p className={`mb-1 text-[10px] font-semibold uppercase tracking-[0.12em] ${message.role === "user" ? "text-right text-slate-500" : "text-violet-400"}`}>
                {message.role === "user" ? "You" : "BoliNote"}
              </p>
              <div className={`whitespace-pre-wrap rounded-lg px-3.5 py-2.5 text-[13px] leading-6 ${message.role === "user" ? "bg-indigo-600 text-white" : "border border-night-700 bg-night-900 text-slate-300"}`}>
                {message.content}
              </div>
            </div>
          </div>
        ))}

        {sending && (
          <div className="flex justify-start">
            <div>
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-violet-400">BoliNote</p>
              <div aria-label="Checking the meeting notes" className="flex items-center gap-2 rounded-lg border border-night-700 bg-night-900 px-3 py-2.5 text-xs text-slate-500">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                Checking the notes…
              </div>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-50 p-2.5 text-xs text-rose-200">
          <span className="min-w-0 flex-1">{error}</span>
          {retryQuestion && (
            <button type="button" onClick={handleRetry} className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 px-2 py-1 font-medium hover:bg-rose-100">
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Retry
            </button>
          )}
          <button type="button" onClick={() => { setError(null); setRetryQuestion(null); }} className="rounded-md px-1.5 py-1 text-rose-300 hover:bg-rose-100" aria-label="Dismiss chat error">
            Dismiss
          </button>
        </div>
      )}

      <div className="mt-3 flex items-center gap-2">
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask about a decision, owner, or date…"
          aria-label="Your question about this meeting"
          disabled={sending}
          maxLength={2000}
          className="min-w-0 flex-1 rounded-lg border border-night-600 bg-night-900 px-3.5 py-2.5 text-sm text-slate-200 placeholder:text-slate-500 transition focus:border-indigo-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={!input.trim() || sending}
          aria-label="Send question"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {sending ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
      <p className="mt-2 text-[10px] leading-4 text-slate-500">Check important details against the transcript.</p>
    </section>
  );
}
