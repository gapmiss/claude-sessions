// ── Record types ──────────────────────────────────────────────
export const RT_USER = 'user';
export const RT_ASSISTANT = 'assistant';
export const RT_PROGRESS = 'progress';
export const RT_QUEUE_OPERATION = 'queue-operation';
export const RT_FILE_HISTORY = 'file-history-snapshot';
export const RT_FILE_HISTORY_DELTA = 'file-history-delta';
export const RT_LAST_PROMPT = 'last-prompt';
export const RT_SUMMARY = 'summary';
export const RT_SYSTEM = 'system';
export const RT_CUSTOM_TITLE = 'custom-title';
export const RT_AGENT_NAME = 'agent-name';
export const RT_AGENT_COLOR = 'agent-color';
export const RT_MODE = 'mode';
export const RT_AI_TITLE = 'ai-title';
export const RT_PR_LINK = 'pr-link';
export const RT_COST_STATE = 'cost-state';
export const RT_ATTACHMENT = 'attachment';

/** Attachment subtype carrying a message typed while Claude was working. */
export const ATTACHMENT_QUEUED_COMMAND = 'queued_command';

export const SKIP_RECORD_TYPES = new Set([RT_FILE_HISTORY, RT_FILE_HISTORY_DELTA, RT_LAST_PROMPT, RT_PROGRESS, RT_QUEUE_OPERATION, RT_AGENT_NAME, RT_AGENT_COLOR, RT_MODE, RT_AI_TITLE, RT_PR_LINK]);

/**
 * Substring patterns for quick record type filtering (avoids JSON parsing).
 * Used by streaming-reader and session-search for performance.
 */
export const SKIP_TYPE_STRINGS = [
	'"type":"file-history-snapshot"',
	'"type":"file-history-delta"',
	'"type":"queue-operation"',
	'"type":"progress"',
	'"type":"last-prompt"',
	'"type":"custom-title"',
	'"type":"agent-name"',
	'"type":"agent-color"',
	'"type":"mode"',
	'"type":"ai-title"',
	'"type":"pr-link"',
	'"type":"api-request"',
	'"type":"api-request-blob"',
	'"type":"api-request-shape"',
];

/** Substring pattern for custom-title records. */
export const CUSTOM_TITLE_PATTERN = '"type":"custom-title"';

/** Substring pattern for ai-title records (the title Claude Code generates). */
export const AI_TITLE_PATTERN = '"type":"ai-title"';

// ── Content block types ──────────────────────────────────────
export const BT_TEXT = 'text';
export const BT_THINKING = 'thinking';
export const BT_TOOL_USE = 'tool_use';
export const BT_TOOL_RESULT = 'tool_result';

// ── Thinking signature tags ──────────────────────────────────
// Since ~2.1.286 some `thinking` blocks are user-facing narration that Claude
// Code renders as plain assistant text. The only marker is inside the opaque
// signature: base64 protobuf, field 2 -> field 1 -> field 8 holds a tag string.
// Mirrors Claude Code's own classifier; unlisted tags stay ordinary thinking.
export const SIGNATURE_TAG_PATH = [2, 1] as const;
export const SIGNATURE_TAG_FIELD = 8;
export const SIGNATURE_TAG_NARRATION = 'narration';
export const BT_IMAGE = 'image';

// ── Progress data subtypes ───────────────────────────────────
export const PROGRESS_AGENT = 'agent_progress';

// ── Sub-agent tool names ─────────────────────────────────────
// STRUCTURAL ASSUMPTION: only these tool names trigger sub-agent session
// resolution. If Claude Code introduces new agent tool names, add them here.
export const SUBAGENT_TOOL_NAMES = new Set(['Agent', 'Task']);

// ── Reviewed attachment subtypes ─────────────────────────────
// Attachment subtypes we looked at and chose not to render. Each entry records
// why, so a later reader can tell a decision from a shrug. Anything absent from
// this map still raises an `unknown_attachment_type` warning — that warning is
// what would have caught the `hook_permission_decision` change in CC 2.1.214,
// so do not add an entry here just to silence noise.
//
// Criterion: does the record carry information that appears nowhere else in the
// timeline and changes what a reader understands happened? If yes, render it.
export const REVIEWED_ATTACHMENT_TYPES = new Map<string, string>([
	['deferred_tools_delta', 'Harness bookkeeping — tool-schema churn, no bearing on what happened in the session'],
	['agent_listing_delta', 'Harness bookkeeping — available-agent churn; actual agent runs appear as Agent tool calls'],
	['compact_file_reference', 'Path only, no content; the file is visible via the tool call that read it'],
	['already_read_file', 'Cache hit marker (content is `file_unchanged`); the original read is already in the timeline'],
	['directory', 'Directory listing from an @-mention; the same paths surface through the tool calls that follow'],
	['plan_file_reference', 'Plan text is already rendered via plan_mode_exit and the ExitPlanMode tool call'],
	['companion_intro', 'Cosmetic — names the terminal companion, carries no session information'],
	['total_tokens_reminder', 'Context-budget banner injected each turn; the token counts it tracks are already in session stats'],
	['edited_text_file', 'Fires whenever a file changes on disk, including edits made by a Bash command in this same session, so "edited outside Claude Code" would be wrong as often as right'],
	['file', 'Contents of an @-mentioned file. The user attached it and the prompt referencing it is already in the timeline'],
	['diagnostics', 'LSP errors shown to Claude. Re-sent on every turn until fixed, so a single unresolved error produces hundreds of records'],
	['plan_mode', 'Mode transition only; the plan itself renders via the ExitPlanMode tool call'],
	['plan_mode_exit', 'Mode transition only; the plan itself renders via the ExitPlanMode tool call'],
	['invoked_skills', 'The skill invocation is already visible in the transcript that triggered it'],
	['environment', 'Working directory, platform, shell, OS — already extracted into session metadata (cwd, model, version)'],
	['model', 'Model identity (id, marketing name, cutoff) — already extracted into session metadata'],
	['instructions', 'CLAUDE.md file paths and contents — already visible as system-reminder tags in the transcript'],
	['session_context', 'User email, git status — already visible as system-reminder tags in the transcript'],
	['date', 'Current date — already visible as a system-reminder tag in the transcript'],
	['remote_session_change', 'Commit/PR attribution config and managed-operation flags — harness config, not a session event'],
	['prompt_snapshot', 'Full system prompt array — the prompt text is already in the transcript as system-reminder tags'],
	['deferred_tools_record', 'Full tool schemas for deferred tools — same category as deferred_tools_delta (harness bookkeeping)'],
	['credential_org', 'The account organization UUID behind the session credential. Login bookkeeping, not a session event, and an account identifier best kept out of exports'],
	['auto_mode', 'Mode transition plus a model-facing reminder (prefer Bash for reads and small edits). The mode itself shows in System events via permission-mode records'],
	['auto_mode_exit', 'Mode transition plus a model-facing reminder to resume the dedicated tools. Same reasoning as auto_mode'],
	['silent_turn_reminder','Harness nudge telling the model to post a progress update after a long silent stretch — model-facing only, no session data'],
	['batching_reminder_sent', 'Harness nudge telling the model to batch independent tool calls into one response — model-facing only, no session data'],
	['thinking_drop', 'Request telemetry: earlier thinking blocks left out of the API request (e.g. model_mismatch after a model switch). The blocks are still in the transcript, so nothing is missing for the reader'],
	// CC ~2.1.322. Written instead of `file` when the mentioned file is not attached.
	['at_mention_reference', 'An @-mentioned file that was not attached (`unread`, e.g. too_large), with its path and size. The prompt already shows the @-mention, and any reads that follow appear as tool calls'],
]);

// Record types we looked at and chose not to render, same criterion and same
// warning behaviour as REVIEWED_ATTACHMENT_TYPES above.
export const REVIEWED_RECORD_TYPES = new Map<string, string>([
	['atis-latch', 'Empty payload (`atis` is always an empty string) plus the session id — harness bookkeeping'],
	['cost-state', 'Session totals. The summary panel already shows cost and token counts from per-turn usage'],
	// Raw API request log (CC ~2.1.301). Content-addressed: a request rebuilds
	// `messages` from the prior request's first `keep` entries plus `tail` blob hashes.
	['api-request', 'Request params (model, betas, effort, safeguards) and blob hashes for the messages. The conversation is already in the transcript'],
	['api-request-blob', 'One message chunk keyed by `hash`. Duplicates user, assistant, and system content already in the transcript'],
	['api-request-shape', 'System prompt and tool definitions keyed by `shapeHash`. Model-facing setup, not session activity'],
	// CC ~2.1.311. Written just before the first use of each new tool.
	['tools-used', 'Running list of distinct tool names used so far (`tools`). Derivable from tool_use blocks, and the summary panel already charts tool usage'],
	// CC ~2.1.317. Repeated through the session with the same values.
	['session-owner', 'Account and organization UUIDs that own the session (`accountUuid`, `organizationUuid`, `sessionId`). Identity metadata the reader does not show'],
	// CC 2.1.337. About one per API request, always with the same values.
	['api-request-route', 'Which provider and credential served an API request (`provider`, `credential`, `sessionId`), for example anthropic and login. Routing metadata, not session activity'],
]);

// ── Special model values ─────────────────────────────────────
export const MODEL_SYNTHETIC = '<synthetic>';

// ── System record subtypes ───────────────────────────────────
export const SUBTYPE_LOCAL_COMMAND = 'local_command';
export const SUBTYPE_STOP_HOOK_SUMMARY = 'stop_hook_summary';

// ── XML tags (Claude Code internal protocol) ─────────────────
// STRUCTURAL ASSUMPTION: these tags are parsed via regex (see RE_* constants below).
// If Claude Code changes its XML schema, update both the tag strings and regexes.
export const TAG_TASK_NOTIFICATION = '<task-notification>';
export const TAG_COMMAND_MESSAGE_OPEN = '<command-message>';

// ── Peer messages (CC ~2.1.286+) ─────────────────────────────
// A queued_command whose `origin.kind` is "peer" came from another agent, not
// the user. With `origin.handback` it is a background subagent's final report;
// the task-notification `<result>` then only points at it. `origin.body` opens
// with a one-line HANDBACK_PREFIX frame, and every report line is indented.
export const ORIGIN_KIND_PEER = 'peer';
export const HANDBACK_PREFIX = '[Subagent hand-back]';
export const HANDBACK_INDENT = '  ';

// ── XML tag regexes (reusable, compiled once) ────────────────
export const RE_COMMAND_NAME = /<command-name>(\/[\w:./-]+)<\/command-name>/;
export const RE_COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
export const RE_EXIT_COMMAND = /^(?:<command-message>[\s\S]*?<\/command-message>\s*)?<command-name>\/exit<\/command-name>/;
export const RE_SLASH_COMMAND = /^(?:<command-message>[\s\S]*?<\/command-message>\s*)?<command-name>(\/[\w:./-]+)<\/command-name>/;
export const RE_LOCAL_STDOUT = /^<local-command-stdout>/;
export const RE_LOCAL_CAVEAT = /^<local-command-caveat>/;
export const RE_LOCAL_STDERR = /^<local-command-stderr>/;
export const RE_SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
export const RE_COMMAND_MESSAGE_STRIP = /<command-message>[\s\S]*?<\/command-message>/g;
export const RE_COMMAND_ARGS_STRIP = /<command-args>[\s\S]*?<\/command-args>/g;
export const RE_IMAGE_REF = /\[Image:\s*source:\s*.+?\]/gi;
export const RE_TOOL_USE_ERROR = /^<tool_use_error>([\s\S]*?)<\/tool_use_error>\s*$/;
export const RE_LOCAL_STDOUT_TAGS = /<\/?local-command-stdout>/g;

// ── User bash command tags ──────────────────────────────────
export const RE_BASH_INPUT = /^<bash-input>([\s\S]*?)<\/bash-input>/;
export const RE_BASH_STDOUT = /^<bash-stdout>([\s\S]*?)<\/bash-stdout>/;
export const RE_BASH_STDERR = /<bash-stderr>([\s\S]*?)<\/bash-stderr>/;

// ── Task notification XML tag regexes ────────────────────────
export const RE_TN_TOOL_USE_ID = /<tool-use-id>([\s\S]*?)<\/tool-use-id>/;
export const RE_TN_TASK_ID = /<task-id>([\s\S]*?)<\/task-id>/;
export const RE_TN_RESULT = /<result>([\s\S]*?)<\/result>/;
export const RE_TN_SUMMARY = /<summary>([\s\S]*?)<\/summary>/;
export const RE_TN_DURATION = /<duration_ms>([\s\S]*?)<\/duration_ms>/;

// ── Agent ID extraction (from tool_result text) ────────────
export const RE_AGENT_ID = /agentId:\s*(\S+)/;

// ── Display strings ──────────────────────────────────────────
export const TEXT_SESSION_ENDED = '*Session ended*';
export const TEXT_INTERRUPTION = '*Request interrupted by user*';
export const PREFIX_INTERRUPTION = '[Request interrupted by user';

// ── ANSI escape code patterns ──────────────────────────────
const ESC = String.fromCharCode(0x1b);
/** Test whether text contains ANSI escape codes */
export const ANSI_RE = new RegExp(ESC + '\\[' + '[\\d;]*m');
/** Strip all ANSI escape codes (global) */
export const ANSI_STRIP_RE = new RegExp(ESC + '\\[' + '[\\d;]*m', 'g');
/** Parse ANSI escape codes with capture group (global) */
export const ANSI_PARSE_RE = new RegExp(ESC + '\\[' + '([\\d;]*)m', 'g');

// ── Commands with ANSI output ────────────────────────────────
export const ANSI_COMMANDS = new Set(['/context']);

// ── Task management tool names ──────────────────────────────
export const TASK_TOOL_NAMES = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);

// ── Duration calculation ────────────────────────────────────
/** Gap threshold (30 min) — gaps larger than this are excluded from active duration */
export const DURATION_GAP_THRESHOLD_MS = 30 * 60 * 1000;
