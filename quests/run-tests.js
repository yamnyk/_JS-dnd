// Child process entry for combat moves: import the player's file, call its exported solve()
// for each test read from stdin, and print one token-prefixed result line. Messages travel as
// { key, params } parts, and the parent renders them in the language of the save.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const [playerPath, mode] = process.argv.slice(2);
// In count mode every test runs and only the number that passed goes back, never an input or an expected value:
// the player sees how close they are without reading the hidden tests.
const countMode = mode === '--count';
// The first stdin line is the result token, the rest is the tests JSON.
const stdin = readFileSync(0, 'utf8');
const cut = stdin.indexOf('\n');
const token = stdin.slice(0, cut);

const firstLine = (error) =>
  String(error?.message ?? error)
    .split('\n')[0]
    .trim();
const part = (key, params = {}) => ({ key, params });
const raw = (error) => part('check.raw.message', { message: firstLine(error) });
const show = (value) => (value === undefined ? 'undefined' : JSON.stringify(value));
const call = (args) => `solve(${args.map(show).join(', ')})`;

// The tests arrive through JSON.stringify, which writes -0 as 0, so an expected value is never -0. A result of -0
// (from -n or a % b) would then never match the 0 the test wants, while both print as 0. So -0 counts as 0, also
// inside plain arrays and objects.
const withoutNegativeZero = (value) => {
  if (Object.is(value, -0)) return 0;
  if (Array.isArray(value)) return value.map(withoutNegativeZero);
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutNegativeZero(item)]));
  }
  return value;
};
const matches = (got, expected) => isDeepStrictEqual(withoutNegativeZero(got), expected);

function emit(result) {
  const line = `\n${token} ${JSON.stringify({ expected: '', got: '', message: '', ...result })}\n`;
  process.stdout.write(line, () => process.exit(0));
}

// If the event loop runs dry before a result was printed, something player code returned (or a
// top-level await in their file) will never settle. Say so, instead of exiting without a word.
process.once('beforeExit', () => emit({ status: 'error', message: part('check.neverSettled.message') }));

try {
  const tests = JSON.parse(stdin.slice(cut + 1));
  let mod;
  try {
    mod = await import(pathToFileURL(resolve(playerPath)).href);
  } catch (error) {
    emit({ status: 'error', message: raw(error) });
  }
  if (mod) {
    if (typeof mod.solve !== 'function') {
      emit({ status: 'error', message: part('check.missingSolve.message') });
    } else {
      if (countMode) {
        let passed = 0;
        let threw = null;
        for (const { args, expected } of tests) {
          try {
            if (matches(await mod.solve(...structuredClone(args)), expected)) passed++;
          } catch (error) {
            threw ??= error;
          }
        }
        const total = tests.length;
        emit(
          passed === total
            ? { status: 'pass', passed, total }
            : threw
              ? {
                  status: 'error',
                  passed,
                  total,
                  message: part('check.solveThrew.message', { message: firstLine(threw) }),
                }
              : { status: 'fail', passed, total },
        );
      }
      let outcome = {
        status: 'pass',
        expected: part('check.pass.everyTest'),
        got: part('check.pass.everyTest'),
      };
      for (const { args, expected } of countMode ? [] : tests) {
        let got;
        try {
          got = await mod.solve(...structuredClone(args));
        } catch (error) {
          outcome = { status: 'error', message: part('check.solveThrew.message', { message: firstLine(error) }) };
          break;
        }
        if (!matches(got, expected)) {
          const params = { call: call(args), wanted: show(expected), gave: show(got) };
          outcome = {
            status: 'fail',
            expected: part('check.wrongResult.expected', params),
            got: part('check.wrongResult.got', params),
          };
          break;
        }
      }
      if (!countMode) emit(outcome);
    }
  }
} catch (error) {
  emit({ status: 'error', message: raw(error) });
}
