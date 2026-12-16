import { printable } from './files'

/** The longest kind kept on a call's row, in characters. */
const MAX_KIND_CHARS = 120
// What of a line is read: the patterns below take time growing with its square on a long run of word characters.
const MAX_LINE_CHARS = 1000
// Every terminal control sequence (CSI: colours, a line cleared, the cursor moved, as npm writes them).
const CONTROL_SEQUENCES = /\x1b\[[0-?]*[ -/]*[@-~]/g
const INPUT_ERROR_TAG = '<tool_use_error>'
const INPUT_ERROR_TAGS = /<\/?tool_use_error>/g
const EXIT_CODE_LINE = /^Exit code -?\d+$/
const FAILURE_WORDS = /error|failed|cannot|not found|no such|denied|invalid|exception|does not exist/i
// A count of failures at zero names none: `0 failed`, `0 errors`, `Errors: 0`, `errors=0`. An exception's name is no
// count: `AssertionError: 0 != 3` still names one.
const ZERO_COUNTS = /\b(?:errors|failures|failed|exceptions)\s*[:=]\s*0\b(?!\.\d)|\b0\s+(?:errors?|failures?|failed|exceptions?)\b/gi

const URLS = /\b[a-z][\w+.-]*:\/\/[^\s'"()<>[\]]*[^\s'"()<>[\].,;:]/gi
// A path from a root (`/`, `~/`, `./`, `../`), its line and column with it; a sentence's full stop is not its own.
const ROOTED_PATHS = /(?<![\w~./-])(?:~|\.\.?)?\/[^\s'"()<>[\]{},;:]*[^\s'"()<>[\]{},;:.](?::\d+)*/g
// A relative path is told from a word with a slash (`Input/output`) by a dot before a letter or digit.
const RELATIVE_PATHS = /(?<![\w~./-])[\w@+-][\w.@+-]*(?:\/[\w.@+-]+)+(?::\d+)*/g
// Whole, before the numbers: its hour ends a word (`T09`) and would make one kind an hour.
const ISO_TIMES = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g
const UUIDS = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const HEX_IDS = /\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi
// Not the digits that end a word: `TS2345` and `E404` name the error.
const NUMBERS = /(?<![A-Za-z0-9_])\d+(?:\.\d+)*/g

function relativePath(token: string): string {
  const dots = /\.*$/.exec(token)![0]
  const path = token.slice(0, token.length - dots.length)
  return /\.[a-z0-9]/i.test(path) ? `#${dots}` : token
}

const maskPlaces = (line: string) => line.replace(URLS, '#').replace(ROOTED_PATHS, '#').replace(RELATIVE_PATHS, relativePath)
const maskAll = (line: string) => maskPlaces(line).replace(ISO_TIMES, '#').replace(UUIDS, '#').replace(HEX_IDS, '#').replace(NUMBERS, '#')
const namesFailure = (line: string) => FAILURE_WORDS.test(maskPlaces(line).replace(ZERO_COUNTS, ''))

/**
 * The kind of a failed call's error: the line that says what went wrong, with what changes from call to call masked
 * as `#`. With no line but its exit code, the exit code as it is: then it is all the error says.
 */
export function errorKindOf(error: string): string {
  const lines = error.replace(CONTROL_SEQUENCES, '').replace(INPUT_ERROR_TAGS, '').split(/\r?\n/).map(line => line.slice(0, MAX_LINE_CHARS).trim())
  const exitCode = lines.find(line => EXIT_CODE_LINE.test(line))
  const left = lines.filter(line => line !== '' && !EXIT_CODE_LINE.test(line))
  const line = left.find(namesFailure) ?? left[0]
  const kind = line === undefined ? exitCode ?? 'no message' : maskAll(line).replace(/\s+/g, ' ')
  return [...printable(kind)].slice(0, MAX_KIND_CHARS).join('')
}

/** An input error as a batch gives it (a text that starts with the tag), without its tags; otherwise undefined. */
export function inputErrorOf(response: unknown): string | undefined {
  return typeof response === 'string' && response.startsWith(INPUT_ERROR_TAG) ? response.replace(INPUT_ERROR_TAGS, '') : undefined
}
