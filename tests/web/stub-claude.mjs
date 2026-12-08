// A stand-in for `claude` in server tests: it prints READY, answers lines typed into its terminal, and ends on "quit".
process.stdout.write('READY\r\n');
process.stdin.setRawMode?.(false);
process.stdin.on('data', (chunk) => {
  const text = String(chunk).trim();
  if (text === 'quit') process.exit(3);
  if (text === 'size') process.stdout.write(`SIZE ${process.stdout.columns}x${process.stdout.rows}\r\n`);
  else if (text === 'env') process.stdout.write(`ENV ${process.env.JSDND_WEB}\r\n`);
  else process.stdout.write(`GOT:${text}\r\n`);
});
