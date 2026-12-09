import { describe, it, expect } from 'vitest';
import { ClaudeParser } from '../src/parsers/claude-parser';
import {
	jsonl, assistantText, assistantThinking, assistantEncryptedThinking,
	assistantToolUse, userText, userToolResult,
	fileHistorySnapshot, sidechainAssistant, metaAssistant,
	syntheticAssistant, userInterruption, userSlashCommand, metaSkillExpansion,
	userBashInput, userBashOutput, userBashCaveat, hookPermissionDecision, outputStyle, commandPermissions,
	systemStopHookSummary, permissionMode,
} from './fixtures';

function parse(content: string, filePath = '/test/session.jsonl') {
	return new ClaudeParser().parse(content, filePath);
}

// ─── Format Detection ──────────────────────────────────────────

describe('canParse', () => {
	const parser = new ClaudeParser();

	it('detects Claude JSONL by assistant record with message.role', () => {
		const line = JSON.stringify({
			type: 'assistant',
			message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
		});
		expect(parser.canParse([line])).toBe(true);
	});

	it('detects Claude JSONL by user record with message.role', () => {
		const line = JSON.stringify({
			type: 'user',
			message: { role: 'user', content: 'hello' },
		});
		expect(parser.canParse([line])).toBe(true);
	});

	it('detects Claude JSONL by sessionId field', () => {
		const line = JSON.stringify({
			type: 'file-history-snapshot',
			sessionId: 'abc-123',
		});
		expect(parser.canParse([line])).toBe(true);
	});

	it('rejects non-Claude JSONL', () => {
		const line = JSON.stringify({ type: 'other', data: 123 });
		expect(parser.canParse([line])).toBe(false);
	});

	it('rejects empty input', () => {
		expect(parser.canParse([])).toBe(false);
	});
});

// ─── Basic Turn Merging ────────────────────────────────────────

describe('turn merging', () => {
	it('merges consecutive assistant records into a single turn', () => {
		const session = parse(jsonl(
			assistantThinking('let me think...'),
			assistantText('here is my answer'),
			assistantToolUse('Read', 'tu_1', { file_path: '/foo.ts' }),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].role).toBe('assistant');
		expect(session.turns[0].contentBlocks).toHaveLength(3);
		expect(session.turns[0].contentBlocks[0].type).toBe('thinking');
		expect(session.turns[0].contentBlocks[1].type).toBe('text');
		expect(session.turns[0].contentBlocks[2].type).toBe('tool_use');
	});

	it('flushes assistant turn when user text arrives', () => {
		const session = parse(jsonl(
			assistantText('response 1'),
			userText('question 2'),
			assistantText('response 2'),
		));

		expect(session.turns).toHaveLength(3);
		expect(session.turns[0].role).toBe('assistant');
		expect(session.turns[1].role).toBe('user');
		expect(session.turns[2].role).toBe('assistant');
	});

	it('creates a user turn from user text content', () => {
		const session = parse(jsonl(
			userText('hello world'),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].role).toBe('user');
		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('text');
		if (block.type === 'text') {
			expect(block.text).toBe('hello world');
		}
	});
});

// ─── Tool Result Attachment ────────────────────────────────────

describe('tool result attachment', () => {
	it('attaches tool results to preceding assistant turn', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'ls' }),
			userToolResult([{ toolUseId: 'tu_1', content: 'file1.ts\nfile2.ts' }]),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].role).toBe('assistant');
		expect(session.turns[0].contentBlocks).toHaveLength(2);
		expect(session.turns[0].contentBlocks[0].type).toBe('tool_use');
		expect(session.turns[0].contentBlocks[1].type).toBe('tool_result');
	});

	it('does not create a user turn for tool-result-only user records', () => {
		const session = parse(jsonl(
			userText('do something'),
			assistantToolUse('Read', 'tu_1', { file_path: '/a.ts' }),
			userToolResult([{ toolUseId: 'tu_1', content: 'file content' }]),
			assistantText('done'),
		));

		// user, assistant (tool_use + tool_result + text merged)
		expect(session.turns).toHaveLength(2);
		expect(session.turns[0].role).toBe('user');
		expect(session.turns[1].role).toBe('assistant');
		expect(session.turns[1].contentBlocks).toHaveLength(3);
	});

	it('preserves tool name on tool_result via toolUseNames map', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'echo hi' }),
			userToolResult([{ toolUseId: 'tu_1', content: 'hi' }]),
		));

		const result = session.turns[0].contentBlocks[1];
		expect(result.type).toBe('tool_result');
		if (result.type === 'tool_result') {
			expect(result.toolName).toBe('Bash');
		}
	});

	it('marks error results with isError', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'bad' }),
			userToolResult([{ toolUseId: 'tu_1', content: 'error!', isError: true }]),
		));

		const result = session.turns[0].contentBlocks[1];
		if (result.type === 'tool_result') {
			expect(result.isError).toBe(true);
		}
	});
});

// ─── Deduplication ─────────────────────────────────────────────

describe('deduplication', () => {
	it('keeps the last record when uuid is duplicated (streaming)', () => {
		const uuid = crypto.randomUUID();
		const session = parse(jsonl(
			assistantText('partial...', { uuid }),
			assistantText('complete answer', { uuid }),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].contentBlocks).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'text') {
			expect(block.text).toBe('complete answer');
		}
	});

	it('does not deduplicate records with different uuids', () => {
		const session = parse(jsonl(
			assistantText('first'),
			assistantText('second'),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].contentBlocks).toHaveLength(2);
	});
});

// ─── Record Filtering ──────────────────────────────────────────

describe('record filtering', () => {
	it('skips file-history-snapshot records', () => {
		const session = parse(jsonl(
			fileHistorySnapshot(),
			assistantText('hello'),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].contentBlocks[0].type).toBe('text');
	});

	it('skips metadata-only record types without warning', () => {
		const session = parse(jsonl(
			{ type: 'file-history-delta', messageId: 'm1', trackingPath: 'a.ts' },
			{ type: 'agent-color', agentColor: 'purple', sessionId: 's1' },
			{ type: 'pr-link', prNumber: 28, prUrl: 'https://example.com/pr/28' },
			assistantText('hello'),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.warnings).toBeUndefined();
	});

	it('skips isSidechain records by default', () => {
		const session = parse(jsonl(
			sidechainAssistant('sidechain text'),
			assistantText('main text'),
		));

		expect(session.turns).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'text') {
			expect(block.text).toBe('main text');
		}
	});

	it('includes isSidechain records when allowSidechain is true', () => {
		const parser = new ClaudeParser({ allowSidechain: true });
		const session = parser.parse(jsonl(
			sidechainAssistant('sidechain text'),
		), '/test/session.jsonl');

		expect(session.turns).toHaveLength(1);
	});

	it('skips isMeta assistant records', () => {
		const session = parse(jsonl(
			metaAssistant('meta content'),
			assistantText('real content'),
		));

		expect(session.turns).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'text') {
			expect(block.text).toBe('real content');
		}
	});

	it('skips synthetic model records', () => {
		const session = parse(jsonl(
			syntheticAssistant('synthetic'),
			assistantText('real'),
		));

		expect(session.turns).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'text') {
			expect(block.text).toBe('real');
		}
	});

	it('skips encrypted thinking blocks (signature only)', () => {
		const session = parse(jsonl(
			assistantEncryptedThinking(),
			assistantText('visible text'),
		));

		expect(session.turns).toHaveLength(1);
		// Only the text block should remain (encrypted thinking produces null)
		expect(session.turns[0].contentBlocks).toHaveLength(1);
		expect(session.turns[0].contentBlocks[0].type).toBe('text');
	});
});

// ─── Token Usage ───────────────────────────────────────────────

describe('token usage', () => {
	it('extracts token counts from assistant records', () => {
		const session = parse(jsonl(
			assistantText('hello', {
				msgId: 'msg_1',
				usage: {
					input_tokens: 10,
					output_tokens: 50,
					cache_read_input_tokens: 1000,
					cache_creation_input_tokens: 200,
				},
			}),
		));

		expect(session.stats.inputTokens).toBe(10);
		expect(session.stats.outputTokens).toBe(50);
		expect(session.stats.cacheReadTokens).toBe(1000);
		expect(session.stats.cacheCreationTokens).toBe(200);
		expect(session.stats.totalTokens).toBe(1260);
	});

	it('deduplicates tokens by message ID (keeps max)', () => {
		const session = parse(jsonl(
			assistantText('partial', {
				uuid: 'uuid-1',
				msgId: 'msg_1',
				usage: { input_tokens: 10, output_tokens: 20 },
			}),
			assistantText('complete', {
				uuid: 'uuid-2',
				msgId: 'msg_1',
				usage: { input_tokens: 10, output_tokens: 80 },
			}),
		));

		// Should keep max of each field, not sum
		expect(session.stats.inputTokens).toBe(10);
		expect(session.stats.outputTokens).toBe(80);
	});

	it('sums tokens across different messages', () => {
		const session = parse(jsonl(
			assistantText('first', {
				msgId: 'msg_1',
				usage: { input_tokens: 5, output_tokens: 30 },
			}),
			userText('question'),
			assistantText('second', {
				msgId: 'msg_2',
				usage: { input_tokens: 5, output_tokens: 40 },
			}),
		));

		expect(session.stats.inputTokens).toBe(10);
		expect(session.stats.outputTokens).toBe(70);
	});

	it('uses fallback key when message.id is absent', () => {
		// Records without message.id should still have their tokens counted
		const rec = assistantText('no id', {
			uuid: 'uuid-no-id',
			usage: { input_tokens: 5, output_tokens: 25 },
		});
		// Remove the message id
		delete (rec.message as Record<string, unknown>).id;

		const session = parse(jsonl(rec));
		expect(session.stats.outputTokens).toBe(25);
	});
});

// ─── Timestamps & Duration ─────────────────────────────────────

describe('timestamps and duration', () => {
	it('computes duration from first to last timestamp', () => {
		const session = parse(jsonl(
			assistantText('start', { timestamp: '2026-01-01T00:00:00.000Z' }),
			userText('middle', { timestamp: '2026-01-01T00:05:00.000Z' }),
			assistantText('end', { timestamp: '2026-01-01T00:10:00.000Z' }),
		));

		expect(session.stats.durationMs).toBe(10 * 60 * 1000);
	});

	it('handles NaN timestamps gracefully (duration stays 0)', () => {
		const session = parse(jsonl(
			assistantText('start', { timestamp: 'not-a-date' }),
			assistantText('end', { timestamp: 'also-not-a-date' }),
		));

		expect(session.stats.durationMs).toBe(0);
		expect(Number.isNaN(session.stats.durationMs)).toBe(false);
	});

	it('preserves per-block timestamps', () => {
		const ts = '2026-01-01T12:30:00.000Z';
		const session = parse(jsonl(
			assistantText('hello', { timestamp: ts }),
		));

		expect(session.turns[0].contentBlocks[0].timestamp).toBe(ts);
	});
});

// ─── Metadata Extraction ───────────────────────────────────────

describe('metadata extraction', () => {
	it('extracts sessionId, cwd, version, and branch from first record', () => {
		const session = parse(jsonl(
			userText('hi', {
				sessionId: 'sess-abc',
				cwd: '/home/user/project',
			}),
			assistantText('hello'),
		));

		expect(session.metadata.id).toBe('sess-abc');
		expect(session.metadata.cwd).toBe('/home/user/project');
	});

	it('extracts model from assistant record', () => {
		const session = parse(jsonl(
			assistantText('hello', { model: 'claude-opus-4-20250514' }),
		));

		expect(session.metadata.model).toBe('claude-opus-4-20250514');
	});

	it('extracts customTitle from custom-title record', () => {
		const session = parse(jsonl(
			userText('hi'),
			{ type: 'custom-title', customTitle: 'my-session-name', sessionId: 'abc' },
			assistantText('hello'),
		));

		expect(session.metadata.customTitle).toBe('my-session-name');
	});

	it('uses last customTitle when multiple renames occur', () => {
		const session = parse(jsonl(
			userText('hi'),
			{ type: 'custom-title', customTitle: 'first-name', sessionId: 'abc' },
			assistantText('hello'),
			{ type: 'custom-title', customTitle: 'second-name', sessionId: 'abc' },
			userText('more'),
			{ type: 'custom-title', customTitle: 'final-name', sessionId: 'abc' },
		));

		expect(session.metadata.customTitle).toBe('final-name');
	});

	it('leaves customTitle undefined when no custom-title record exists', () => {
		const session = parse(jsonl(
			userText('hi'),
			assistantText('hello'),
		));

		expect(session.metadata.customTitle).toBeUndefined();
	});

	it('extracts aiTitle from ai-title record', () => {
		const session = parse(jsonl(
			userText('hi'),
			{ type: 'ai-title', aiTitle: 'Fix login redirect', sessionId: 'abc' },
			assistantText('hello'),
		));

		expect(session.metadata.aiTitle).toBe('Fix login redirect');
		expect(session.metadata.customTitle).toBeUndefined();
		expect(session.warnings).toBeUndefined();
	});

	it('uses last aiTitle when the generated title changes mid-session', () => {
		const session = parse(jsonl(
			userText('hi'),
			{ type: 'ai-title', aiTitle: 'Dashboard planning', sessionId: 'abc' },
			assistantText('hello'),
			{ type: 'ai-title', aiTitle: 'Dashboard planning', sessionId: 'abc' },
			userText('more'),
			{ type: 'ai-title', aiTitle: 'shop-dashboard', sessionId: 'abc' },
		));

		expect(session.metadata.aiTitle).toBe('shop-dashboard');
	});

	it('keeps customTitle and aiTitle separate when both exist', () => {
		const session = parse(jsonl(
			userText('hi'),
			{ type: 'ai-title', aiTitle: 'Generated title', sessionId: 'abc' },
			{ type: 'custom-title', customTitle: 'my-name', sessionId: 'abc' },
			assistantText('hello'),
		));

		expect(session.metadata.customTitle).toBe('my-name');
		expect(session.metadata.aiTitle).toBe('Generated title');
	});
});

// ─── Orphaned / Pending Tool Calls ─────────────────────────────

describe('orphaned and pending tool calls', () => {
	it('marks last-turn tool calls without results as pending', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'long-running' }),
		));

		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'tool_use') {
			expect(block.isPending).toBe(true);
			expect(block.isOrphaned).toBeUndefined();
		}
	});

	it('marks mid-session tool calls without results as orphaned', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'interrupted' }),
			userText('never mind'),
			assistantText('ok, moving on'),
		));

		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'tool_use') {
			expect(block.isOrphaned).toBe(true);
			expect(block.isPending).toBeUndefined();
		}
	});

	it('does not mark tool calls that have results', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'ls' }),
			userToolResult([{ toolUseId: 'tu_1', content: 'files' }]),
		));

		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'tool_use') {
			expect(block.isPending).toBeUndefined();
			expect(block.isOrphaned).toBeUndefined();
		}
	});
});

// ─── Interruption Handling ─────────────────────────────────────

describe('interruption handling', () => {
	it('attaches interruption message to current assistant turn', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'slow' }),
			userInterruption(),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].role).toBe('assistant');
		const blocks = session.turns[0].contentBlocks;
		const last = blocks[blocks.length - 1];
		expect(last.type).toBe('text');
		if (last.type === 'text') {
			expect(last.text).toBe('*Request interrupted by user*');
		}
	});

	it('does not create a separate user turn for interruption', () => {
		const session = parse(jsonl(
			assistantText('working...'),
			userInterruption(),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].role).toBe('assistant');
	});
});

// ─── Session Stats ─────────────────────────────────────────────

describe('session stats', () => {
	it('counts user and assistant turns', () => {
		const session = parse(jsonl(
			userText('q1'),
			assistantText('a1'),
			userText('q2'),
			assistantText('a2'),
		));

		expect(session.stats.userTurns).toBe(2);
		expect(session.stats.assistantTurns).toBe(2);
	});

	it('counts tool usage by name', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'tu_1', { command: 'ls' }),
			userToolResult([{ toolUseId: 'tu_1', content: 'ok' }]),
			assistantToolUse('Read', 'tu_2', { file_path: '/a.ts' }),
			userToolResult([{ toolUseId: 'tu_2', content: 'ok' }]),
			assistantToolUse('Bash', 'tu_3', { command: 'cat' }),
			userToolResult([{ toolUseId: 'tu_3', content: 'ok' }]),
		));

		expect(session.stats.toolUseCounts['Bash']).toBe(2);
		expect(session.stats.toolUseCounts['Read']).toBe(1);
	});
});

// ─── Edge Cases ────────────────────────────────────────────────

describe('edge cases', () => {
	it('handles empty input', () => {
		const session = parse('');
		expect(session.turns).toHaveLength(0);
	});

	it('handles malformed JSON lines gracefully', () => {
		const session = parse(jsonl(
			assistantText('valid'),
		) + '\n{broken json\nnot json at all');

		expect(session.turns).toHaveLength(1);
	});

	it('handles assistant record with empty text (skipped)', () => {
		const session = parse(jsonl(
			assistantText(''),
			assistantText('real text'),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].contentBlocks).toHaveLength(1);
	});

	it('handles whitespace-only text blocks (skipped)', () => {
		const session = parse(jsonl(
			assistantText('   \n\t  '),
			assistantText('actual content'),
		));

		expect(session.turns).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		if (block.type === 'text') {
			expect(block.text).toBe('actual content');
		}
	});

	it('extracts project name from file path', () => {
		const session = parse(
			jsonl(assistantText('hi')),
			'/home/user/.claude/projects/-home-user-myproject/abc.jsonl',
		);

		expect(session.metadata.project).toBeDefined();
	});
});

// ─── Content Block Parsing (claude-content.ts) ─────────────────

describe('content block types', () => {
	it('parses text blocks', () => {
		const session = parse(jsonl(assistantText('hello world')));
		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('text');
		if (block.type === 'text') {
			expect(block.text).toBe('hello world');
		}
	});

	it('parses thinking blocks', () => {
		const session = parse(jsonl(assistantThinking('deep thought')));
		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('thinking');
		if (block.type === 'thinking') {
			expect(block.thinking).toBe('deep thought');
		}
	});

	it('parses tool_use blocks with input', () => {
		const session = parse(jsonl(
			assistantToolUse('Edit', 'tu_1', {
				file_path: '/foo.ts',
				old_string: 'a',
				new_string: 'b',
			}),
		));

		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('tool_use');
		if (block.type === 'tool_use') {
			expect(block.name).toBe('Edit');
			expect(block.id).toBe('tu_1');
			expect(block.input).toEqual({
				file_path: '/foo.ts',
				old_string: 'a',
				new_string: 'b',
			});
		}
	});
});

// ─── Slash Command / Skill Expansion ────────────────────────────

describe('slash command parsing', () => {
	it('detects skill command with <command-message> prefix and colon in name', () => {
		const session = parse(jsonl(
			userSlashCommand('/wrap:wrap'),
			assistantText('response'),
		));

		expect(session.turns).toHaveLength(2);
		const userBlock = session.turns[0].contentBlocks[0];
		expect(userBlock.type).toBe('text');
		if (userBlock.type === 'text') {
			// Display name strips colon suffix: /wrap:wrap → /wrap
			expect(userBlock.text).toBe('/wrap');
		}
	});

	it('captures isMeta skill expansion as slash_command block', () => {
		const session = parse(jsonl(
			userSlashCommand('/wrap:wrap'),
			metaSkillExpansion('Capture session state and write to CLAUDE.md.\n\n## Instructions\n\n1. Read CLAUDE.md'),
			assistantText('Done.'),
		));

		expect(session.turns).toHaveLength(2); // user + assistant
		const userTurn = session.turns[0];
		expect(userTurn.contentBlocks).toHaveLength(2); // text + slash_command
		expect(userTurn.contentBlocks[0].type).toBe('text');
		expect(userTurn.contentBlocks[1].type).toBe('slash_command');
		if (userTurn.contentBlocks[1].type === 'slash_command') {
			expect(userTurn.contentBlocks[1].commandName).toBe('/wrap:wrap');
			expect(userTurn.contentBlocks[1].text).toContain('Capture session state');
		}
	});

	it('strips system-reminder tags from skill expansion text', () => {
		const session = parse(jsonl(
			userSlashCommand('/test:run'),
			metaSkillExpansion('Run the tests.\n<system-reminder>internal data</system-reminder>\nDone.'),
			assistantText('OK'),
		));

		const slashBlock = session.turns[0].contentBlocks[1];
		if (slashBlock.type === 'slash_command') {
			expect(slashBlock.text).not.toContain('system-reminder');
			expect(slashBlock.text).toContain('Run the tests.');
		}
	});

	it('skips isMeta user records without a pending slash command', () => {
		const session = parse(jsonl(
			userText('hello'),
			metaSkillExpansion('orphaned expansion'),
			assistantText('world'),
		));

		// The orphaned isMeta user record should be skipped
		expect(session.turns).toHaveLength(2); // user + assistant
		expect(session.turns[0].contentBlocks).toHaveLength(1);
		expect(session.turns[0].contentBlocks[0].type).toBe('text');
	});

	it('handles built-in slash commands without colon', () => {
		const session = parse(jsonl(
			userText('<command-name>/compact</command-name>'),
			assistantText('compacted'),
		));

		expect(session.turns).toHaveLength(2);
		const userBlock = session.turns[0].contentBlocks[0];
		if (userBlock.type === 'text') {
			expect(userBlock.text).toBe('/compact');
		}
	});
});

describe('user bash command consolidation', () => {
	it('consolidates bash-input and bash-stdout into a single BashCommandBlock', () => {
		const session = parse(jsonl(
			userBashInput('./copy-to-vaults.sh'),
			userBashOutput('Plugin copied to vaults.'),
		));

		expect(session.turns).toHaveLength(1);
		expect(session.turns[0].role).toBe('user');
		expect(session.turns[0].contentBlocks).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('bash_command');
		if (block.type === 'bash_command') {
			expect(block.command).toBe('./copy-to-vaults.sh');
			expect(block.stdout).toBe('Plugin copied to vaults.');
			expect(block.stderr).toBe('');
		}
	});

	it('filters isMeta caveat and still consolidates remaining records', () => {
		const session = parse(jsonl(
			userBashCaveat(),
			userBashInput('./build.sh'),
			userBashOutput('Build complete.'),
		));

		expect(session.turns).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('bash_command');
		if (block.type === 'bash_command') {
			expect(block.command).toBe('./build.sh');
			expect(block.stdout).toBe('Build complete.');
		}
	});

	it('captures stderr content', () => {
		const session = parse(jsonl(
			userBashInput('npm test'),
			userBashOutput('', 'Error: test failed'),
		));

		expect(session.turns).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('bash_command');
		if (block.type === 'bash_command') {
			expect(block.stdout).toBe('');
			expect(block.stderr).toBe('Error: test failed');
		}
	});

	it('handles empty stdout and empty stderr', () => {
		const session = parse(jsonl(
			userBashInput('mkdir test'),
			userBashOutput('', ''),
		));

		expect(session.turns).toHaveLength(1);
		const block = session.turns[0].contentBlocks[0];
		expect(block.type).toBe('bash_command');
		if (block.type === 'bash_command') {
			expect(block.command).toBe('mkdir test');
			expect(block.stdout).toBe('');
			expect(block.stderr).toBe('');
		}
	});

	it('handles bash-input without subsequent bash-stdout (orphaned)', () => {
		const session = parse(jsonl(
			userBashInput('./orphan.sh'),
			userText('next question'),
			assistantText('response'),
		));

		expect(session.turns).toHaveLength(3);
		expect(session.turns[0].contentBlocks[0].type).toBe('bash_command');
		if (session.turns[0].contentBlocks[0].type === 'bash_command') {
			expect(session.turns[0].contentBlocks[0].command).toBe('./orphan.sh');
			expect(session.turns[0].contentBlocks[0].stdout).toBe('');
		}
		expect(session.turns[1].contentBlocks[0].type).toBe('text');
	});

	it('handles bash commands between assistant turns', () => {
		const session = parse(jsonl(
			assistantText('first response'),
			userBashInput('ls'),
			userBashOutput('file1.ts\nfile2.ts'),
			assistantText('second response'),
		));

		expect(session.turns).toHaveLength(3);
		expect(session.turns[0].role).toBe('assistant');
		expect(session.turns[1].role).toBe('user');
		expect(session.turns[1].contentBlocks[0].type).toBe('bash_command');
		expect(session.turns[2].role).toBe('assistant');
	});
});

// ─── Cost Estimation ───────────────────────────────────────────

describe('cost estimation', () => {
	it('bills 5-minute cache writes at 1.25x the input rate', () => {
		const session = parse(jsonl(assistantText('hi', {
			model: 'claude-opus-5',
			usage: {
				input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0,
				cache_creation_input_tokens: 1_000_000,
				cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 0 },
			},
		})));

		expect(session.stats.costUSD).toBeCloseTo(6.25, 6);
	});

	it('bills 1-hour cache writes at 2x the input rate', () => {
		const session = parse(jsonl(assistantText('hi', {
			model: 'claude-opus-5',
			usage: {
				input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0,
				cache_creation_input_tokens: 1_000_000,
				cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000_000 },
			},
		})));

		expect(session.stats.costUSD).toBeCloseTo(10.00, 6);
	});

	it('splits a mixed-TTL cache write across both rates', () => {
		const session = parse(jsonl(assistantText('hi', {
			model: 'claude-opus-5',
			usage: {
				input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0,
				cache_creation_input_tokens: 1_000_000,
				cache_creation: { ephemeral_5m_input_tokens: 400_000, ephemeral_1h_input_tokens: 600_000 },
			},
		})));

		// 0.4M at $6.25/M + 0.6M at $10.00/M
		expect(session.stats.costUSD).toBeCloseTo(2.50 + 6.00, 6);
	});

	it('falls back to the 5-minute rate when no TTL breakdown is recorded', () => {
		const session = parse(jsonl(assistantText('hi', {
			model: 'claude-opus-5',
			usage: {
				input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0,
				cache_creation_input_tokens: 1_000_000,
			},
		})));

		expect(session.stats.costUSD).toBeCloseTo(6.25, 6);
	});

	it('prices input, output and cache reads per model family', () => {
		const session = parse(jsonl(assistantText('hi', {
			model: 'claude-opus-5',
			usage: {
				input_tokens: 1_000_000, output_tokens: 1_000_000,
				cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0,
			},
		})));

		expect(session.stats.costUSD).toBeCloseTo(5 + 25 + 0.50, 6);
	});

	it('prices each model separately when a session mixes them', () => {
		const session = parse(jsonl(
			assistantText('a', {
				model: 'claude-opus-5',
				usage: { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
			}),
			assistantText('b', {
				model: 'claude-haiku-4-5',
				usage: { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
			}),
		));

		expect(session.stats.costUSD).toBeCloseTo(5 + 1, 6);
	});
});

// ─── System events: permission hooks ───────────────────────────

describe('hook_permission_decision attachments (CC 2.1.214+)', () => {
	it('parses an allow decision and keys it to the tool_use id', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'toolu_1', { command: 'ls' }),
			hookPermissionDecision('toolu_1', 'allow'),
		));

		const events = session.systemEvents.filter(e => e.type === 'hook_permission_decision');
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			type: 'hook_permission_decision',
			hookEvent: 'PermissionRequest',
			decision: 'allow',
			toolUseId: 'toolu_1',
		});
	});

	it('parses a deny decision', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'toolu_2', { command: 'rm -rf /' }),
			hookPermissionDecision('toolu_2', 'deny'),
		));

		const events = session.systemEvents.filter(e => e.type === 'hook_permission_decision');
		expect(events[0]).toMatchObject({ decision: 'deny', toolUseId: 'toolu_2' });
	});

	it('does not emit an unknown-attachment warning for a known subtype', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'toolu_3', { command: 'ls' }),
			hookPermissionDecision('toolu_3', 'allow'),
		));

		expect(session.warnings?.some(w => w.type === 'unknown_attachment_type')).toBeFalsy();
	});

	it('warns instead of silently dropping an unrecognized attachment subtype', () => {
		const session = parse(jsonl(
			assistantText('hi'),
			{
				type: 'attachment',
				uuid: 'a1',
				timestamp: '2026-01-01T00:00:00.000Z',
				attachment: { type: 'some_future_subtype', foo: 1 },
			},
		));

		const warning = session.warnings?.find(w => w.type === 'unknown_attachment_type');
		expect(warning).toBeDefined();
		expect(warning?.count).toBe(1);
		expect(warning?.message).toContain('some_future_subtype');
	});
});

// ─── System events: output style ───────────────────────────────

describe('output_style attachments', () => {
	it('collapses repeated identical values into a single event', () => {
		const session = parse(jsonl(
			outputStyle('Terse'),
			assistantText('a'),
			outputStyle('Terse'),
			outputStyle('Terse'),
		));

		const events = session.systemEvents.filter(e => e.type === 'output_style');
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ type: 'output_style', style: 'Terse' });
	});

	it('emits a second event when the style changes mid-session', () => {
		const session = parse(jsonl(
			outputStyle('Terse'),
			assistantText('a'),
			outputStyle('Signal'),
			outputStyle('Signal'),
		));

		const events = session.systemEvents.filter(e => e.type === 'output_style');
		expect(events.map(e => (e as { style: string }).style)).toEqual(['Terse', 'Signal']);
	});

	it('ignores an output_style attachment with no style value', () => {
		const session = parse(jsonl(
			assistantText('a'),
			{ type: 'attachment', uuid: 'x', timestamp: '2026-01-01T00:00:00.000Z', attachment: { type: 'output_style' } },
		));

		expect(session.systemEvents.filter(e => e.type === 'output_style')).toHaveLength(0);
	});

	it('no longer reports output_style as an unknown attachment type', () => {
		const session = parse(jsonl(assistantText('a'), outputStyle('Terse')));
		expect(session.warnings?.some(w => w.message.includes('output_style'))).toBeFalsy();
	});
});

// ─── System events: command permissions ────────────────────────

describe('command_permissions attachments', () => {
	it('emits an event for a non-empty allowed-tools grant', () => {
		const session = parse(jsonl(
			assistantText('a'),
			commandPermissions(['Agent', 'Read(~/**)', 'Edit(~/.claude/settings.json)']),
		));

		const events = session.systemEvents.filter(e => e.type === 'command_permissions');
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			type: 'command_permissions',
			allowedTools: ['Agent', 'Read(~/**)', 'Edit(~/.claude/settings.json)'],
		});
	});

	it('ignores empty grants, which are the overwhelming majority', () => {
		const session = parse(jsonl(
			assistantText('a'),
			commandPermissions([]),
			commandPermissions([]),
		));

		expect(session.systemEvents.filter(e => e.type === 'command_permissions')).toHaveLength(0);
	});

	it('collapses an unchanged repeat but keeps a changed grant', () => {
		const session = parse(jsonl(
			commandPermissions(['Read(~/**)']),
			assistantText('a'),
			commandPermissions(['Read(~/**)']),
			commandPermissions(['Bash(git:*)']),
		));

		const events = session.systemEvents.filter(e => e.type === 'command_permissions');
		expect(events.map(e => (e as { allowedTools: string[] }).allowedTools)).toEqual([
			['Read(~/**)'],
			['Bash(git:*)'],
		]);
	});

	it('drops non-string entries rather than rendering them', () => {
		const session = parse(jsonl(
			assistantText('a'),
			{
				type: 'attachment', uuid: 'x', timestamp: '2026-01-01T00:00:00.000Z',
				attachment: { type: 'command_permissions', allowedTools: ['Agent', 42, null] },
			},
		));

		const events = session.systemEvents.filter(e => e.type === 'command_permissions');
		expect(events[0]).toMatchObject({ allowedTools: ['Agent'] });
	});

	it('no longer reports command_permissions as an unknown attachment type', () => {
		const session = parse(jsonl(assistantText('a'), commandPermissions([])));
		expect(session.warnings?.some(w => w.message.includes('command_permissions'))).toBeFalsy();
	});
});

describe('command_permissions command attribution', () => {
	it('names the slash command by walking the parent chain past intervening attachments', () => {
		const session = parse(jsonl(
			{
				type: 'user', uuid: 'u1', timestamp: '2026-01-01T00:00:00.000Z',
				message: { role: 'user', content: '<command-message>statusline</command-message>\n<command-name>/statusline</command-name>' },
			},
			{
				type: 'attachment', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-01-01T00:00:01.000Z',
				attachment: { type: 'output_style', style: 'Terse' },
			},
			{
				type: 'attachment', uuid: 'a2', parentUuid: 'a1', timestamp: '2026-01-01T00:00:02.000Z',
				attachment: { type: 'command_permissions', allowedTools: ['Read(~/**)'] },
			},
		));

		const events = session.systemEvents.filter(e => e.type === 'command_permissions');
		expect(events[0]).toMatchObject({ commandName: '/statusline', allowedTools: ['Read(~/**)'] });
	});

	it('leaves commandName undefined when no command record is reachable', () => {
		const session = parse(jsonl(
			assistantText('a'),
			commandPermissions(['Read(~/**)']),
		));

		const events = session.systemEvents.filter(e => e.type === 'command_permissions');
		expect((events[0] as { commandName?: string }).commandName).toBeUndefined();
	});
});

// ─── Reviewed attachment/record types ──────────────────────────

function attachment(att: Record<string, unknown>, uuid = 'x') {
	return { type: 'attachment', uuid, timestamp: '2026-01-01T00:00:00.000Z', attachment: att };
}

describe('reviewed attachment subtypes', () => {
	it('stays quiet for a subtype on the reviewed list', () => {
		const session = parse(jsonl(
			assistantText('a'),
			attachment({ type: 'deferred_tools_delta', addedNames: ['Read'] }),
			attachment({ type: 'agent_listing_delta', addedTypes: ['Explore'] }, 'y'),
			attachment({ type: 'total_tokens_reminder', text: '<total_tokens>1 tokens left</total_tokens>' }, 'z'),
			attachment({ type: 'at_mention_reference', mentions: ['/tmp/big.html'], unread: 'too_large', fileSize: 1524383, displayPath: 'big.html' }, 'w'),
		));

		expect(session.warnings?.some(w => w.type === 'unknown_attachment_type')).toBeFalsy();
	});

	it('still warns for a subtype that is neither handled nor reviewed', () => {
		const session = parse(jsonl(
			assistantText('a'),
			attachment({ type: 'some_future_subtype', foo: 1 }),
		));

		expect(session.warnings?.find(w => w.type === 'unknown_attachment_type')?.message)
			.toContain('some_future_subtype');
	});

	it('stays quiet for a reviewed record type but warns for an unreviewed one', () => {
		const quiet = parse(jsonl(
			assistantText('a'),
			{ type: 'atis-latch', atis: '', sessionId: 's1' },
			{ type: 'api-request', id: 'r1', shapeHash: 'h0', keep: 0, tail: ['h1'] },
			{ type: 'api-request-blob', hash: 'h1', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } },
			{ type: 'api-request-shape', shapeHash: 'h0', shape: { system: [], tools: [] } },
			{ type: 'tools-used', tools: ['Bash', 'Write'], sessionId: 's1' },
			{ type: 'session-owner', accountUuid: 'a1', organizationUuid: 'o1', sessionId: 's1' },
			{ type: 'api-request-route', provider: 'anthropic', credential: 'login', sessionId: 's1' },
		));
		expect(quiet.warnings?.some(w => w.type === 'unknown_record_type')).toBeFalsy();

		const noisy = parse(jsonl(assistantText('a'), { type: 'some-future-record' }));
		expect(noisy.warnings?.find(w => w.type === 'unknown_record_type')?.message)
			.toContain('some-future-record');
	});
});

describe('tool-scoped attachments', () => {
	it('parses read_truncation_notice with its authoritative toolUseID', () => {
		const session = parse(jsonl(
			assistantText('a'),
			attachment({ type: 'read_truncation_notice', banner: '[Truncated: lines 1-10 of 900]', toolUseID: 'toolu_1' }),
		));

		expect(session.systemEvents.find(e => e.type === 'read_truncation_notice')).toMatchObject({
			banner: '[Truncated: lines 1-10 of 900]',
			toolUseId: 'toolu_1',
		});
	});

	it('parses blocking and non-blocking hook errors', () => {
		const session = parse(jsonl(
			assistantText('a'),
			attachment({ type: 'hook_blocking_error', blockingError: 'nope', hookName: 'guard', hookEvent: 'PreToolUse', toolUseID: 'toolu_1' }),
			attachment({ type: 'hook_non_blocking_error', command: 'lint', hookName: 'lint', hookEvent: 'PostToolUse', exitCode: 2, durationMs: 40, stdout: 'out', stderr: 'err', toolUseID: 'toolu_2' }, 'y'),
		));

		expect(session.systemEvents.find(e => e.type === 'hook_blocking_error')).toMatchObject({
			blockingError: 'nope', toolUseId: 'toolu_1',
		});
		expect(session.systemEvents.find(e => e.type === 'hook_non_blocking_error')).toMatchObject({
			exitCode: 2, durationMs: 40, toolUseId: 'toolu_2',
		});
	});
});

describe('mid-turn user messages (queued_command)', () => {
	const blocks = (turns: { contentBlocks: { type: string }[] }[]) =>
		turns.flatMap(t => t.contentBlocks).filter(b => b.type === 'queued_message');

	it('renders a string prompt inline in the running turn, not as its own turn', () => {
		const session = parse(jsonl(
			assistantText('working on it'),
			attachment({ type: 'queued_command', prompt: 'open it again', commandMode: 'prompt' }),
		));

		expect(session.turns).toHaveLength(1);
		expect(blocks(session.turns)).toMatchObject([{ text: 'open it again', images: [] }]);
	});

	it('extracts text and images from the content-block form', () => {
		const session = parse(jsonl(
			assistantText('working on it'),
			attachment({
				type: 'queued_command',
				commandMode: 'prompt',
				prompt: [
					{ type: 'text', text: 'here is a screenshot: [Image #1]' },
					{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
				],
			}),
		));

		expect(blocks(session.turns)).toMatchObject([{
			text: 'here is a screenshot: [Image #1]',
			images: [{ mediaType: 'image/png', data: 'AAAA' }],
		}]);
	});

	it('skips task notifications, which are background agent results', () => {
		const session = parse(jsonl(
			assistantText('a'),
			attachment({ type: 'queued_command', prompt: '<task-notification>\n<task-id>x</task-id>\n</task-notification>' }),
		));

		expect(blocks(session.turns)).toHaveLength(0);
	});

	it('skips a message Claude Code also delivered as a real user record', () => {
		const session = parse(jsonl(
			assistantText('a'),
			attachment({ type: 'queued_command', prompt: 'commit' }),
			userText('commit'),
		));

		expect(blocks(session.turns)).toHaveLength(0);
	});

	it('keeps a short message that only appears inside an unrelated later prompt', () => {
		const session = parse(jsonl(
			assistantText('a'),
			attachment({ type: 'queued_command', prompt: 'npx eslint .' }),
			userText('why did `npx eslint .` report nothing?'),
		));

		expect(blocks(session.turns)).toMatchObject([{ text: 'npx eslint .' }]);
	});
});

describe('subagent hand-backs (queued_command with a peer origin)', () => {
	const FRAME = '[Subagent hand-back] The text below is the final report of a subagent. The report follows:';
	const handback = (from: string, report: string, uuid = 'hb') => attachment({
		type: 'queued_command',
		commandMode: 'prompt',
		prompt: `<agent-message from="${from}">\n${FRAME}\n${report}\n</agent-message>`,
		origin: { kind: 'peer', from, name: 'general-purpose', body: `${FRAME}\n${report}`, handback: true },
	}, uuid);
	const notification = (taskId: string, toolUseId: string) => ({
		type: 'queue-operation',
		operation: 'enqueue',
		timestamp: '2026-01-01T00:02:00.000Z',
		content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n<result>This agent's report was delivered to you as a message from "${taskId}". Read it there.\n</result>\n</task-notification>`,
	});
	const all = (turns: { contentBlocks: { type: string }[] }[]) => turns.flatMap(t => t.contentBlocks);

	it('puts the report in the Agent output, leaving a marker where it arrived', () => {
		const session = parse(jsonl(
			assistantToolUse('Agent', 'toolu_a', { description: 'Build it', prompt: 'go', run_in_background: true }),
			userToolResult([{ toolUseId: 'toolu_a', content: 'Async agent launched successfully.' }]),
			handback('agent1', '  Done.\n  \n  **Files**\n  - a.js'),
			notification('agent1', 'toolu_a'),
		));

		const result = all(session.turns).find(b => b.type === 'tool_result') as { content: string };
		expect(result.content).toBe('Done.\n\n**Files**\n- a.js');
		expect(all(session.turns).filter(b => b.type === 'queued_message')).toEqual([
			expect.objectContaining({ text: '', from: 'Build it', handback: true, reportToolUseId: 'toolu_a' }),
		]);
	});

	it('shows a hand-back with no matching notification inline, labeled as the subagent', () => {
		const session = parse(jsonl(
			assistantText('waiting'),
			handback('agent2', '  Report.'),
		));

		expect(all(session.turns).filter(b => b.type === 'queued_message')).toMatchObject([
			{ text: 'Report.', from: 'general-purpose', handback: true },
		]);
	});

	it('labels a non-hand-back peer message with its sender', () => {
		const session = parse(jsonl(
			assistantText('waiting'),
			attachment({
				type: 'queued_command',
				prompt: '<agent-message from="agent3">\nquick question\n</agent-message>',
				origin: { kind: 'peer', from: 'agent3', name: 'Explore', body: 'quick question' },
			}),
		));

		expect(all(session.turns).filter(b => b.type === 'queued_message')).toMatchObject([
			{ text: 'quick question', from: 'Explore', handback: false },
		]);
	});
});

describe('turn-level hooks that carry a toolUseID', () => {
	it('parses a Stop hook error whose toolUseID names no tool call', () => {
		const session = parse(jsonl(
			assistantToolUse('Bash', 'toolu_1', { command: 'ls' }),
			{
				type: 'attachment',
				uuid: 'a1',
				timestamp: '2026-01-01T00:00:00.000Z',
				attachment: {
					type: 'hook_non_blocking_error',
					hookName: 'Stop',
					hookEvent: 'Stop',
					command: 'lockpaw',
					exitCode: 127,
					stdout: '',
					stderr: 'No such file or directory',
					durationMs: 5,
					// A plain uuid, not a toolu_ id — it matches no tool call.
					toolUseID: '2c836d92-0bc9-4030-967b-53640f425dde',
				},
			},
		));

		const evt = session.systemEvents.find(e => e.type === 'hook_non_blocking_error');
		expect(evt).toMatchObject({ hookEvent: 'Stop', exitCode: 127 });

		// The renderer decides inline vs panel by matching against real tool ids,
		// so an event like this must not be mistaken for a tool-scoped one.
		const toolIds = new Set(
			session.turns.flatMap(t => t.contentBlocks).filter(b => b.type === 'tool_use').map(b => (b as { id: string }).id),
		);
		expect(toolIds.has((evt as { toolUseId?: string }).toolUseId ?? '')).toBe(false);
	});
});

// ─── System events: Stop hooks and permission mode ─────────────

describe('stop_hook_summary system records', () => {
	it('captures each summary with its hooks and errors', () => {
		const session = parse(jsonl(
			userText('hi'),
			assistantText('hello'),
			systemStopHookSummary(
				[{ command: '~/.doorman/hook.sh stop', durationMs: 50 }, { command: 'Stop notification' }],
				{ errors: ['Failed with non-blocking status code: lockpaw: No such file or directory'] },
			),
		));

		const events = session.systemEvents.filter(e => e.type === 'stop_hook_summary');
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			hooks: [{ command: '~/.doorman/hook.sh stop', durationMs: 50 }, { command: 'Stop notification', durationMs: undefined }],
			errors: ['Failed with non-blocking status code: lockpaw: No such file or directory'],
			preventedContinuation: false,
		});
	});

	it('skips a summary that ran no hooks', () => {
		const session = parse(jsonl(assistantText('a'), systemStopHookSummary([])));
		expect(session.systemEvents.filter(e => e.type === 'stop_hook_summary')).toHaveLength(0);
	});
});

describe('permission-mode records', () => {
	it('keeps only actual changes, with the turn each took effect', () => {
		const session = parse(jsonl(
			permissionMode('default'),
			userText('one'),
			assistantText('a'),
			permissionMode('default'),
			userText('two'),
			assistantText('b'),
			permissionMode('plan'),
			permissionMode('plan'),
			userText('three'),
		));

		const modes = session.systemEvents.filter(e => e.type === 'permission-mode');
		expect(modes.map(m => [(m as { permissionMode: string }).permissionMode, (m as { turnIndex: number }).turnIndex]))
			.toEqual([['default', 0], ['plan', 4]]);
		// The plan change lands on the user turn that follows it.
		expect(session.turns[4].role).toBe('user');
	});
});
