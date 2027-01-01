import { runNative } from './engine.mjs';

process.once('message', async input => {
  try {
    const result = await runNative(input, input.stream ? event => process.send({ event }) : undefined);
    process.send({ result }, () => process.exit(0));
  } catch (error) {
    process.send({ error: error.message, status: error.status }, () => process.exit(1));
  }
});
