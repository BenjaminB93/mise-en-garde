// Tâche périodique dans le processus : une exécution au démarrage, puis toutes les intervalMs.
// Une exécution encore en cours n'est pas relancée ; une erreur est journalisée et la tâche reste planifiée.

export type Repeating = { stop(): Promise<void> };

export function every(name: string, intervalMs: number, task: () => unknown, error: (message: string) => void = console.error): Repeating {
  let current: Promise<void> | null = null;
  const run = () => {
    if (current) return;
    current = (async () => {
      try {
        await task();
      } catch (err) {
        error(`tâche « ${name} » en échec : ${err instanceof Error ? err.message : String(err)}`);
      }
    })().finally(() => { current = null; });
  };
  const timer = setInterval(run, intervalMs);
  timer.unref();
  run();
  return {
    async stop() {
      clearInterval(timer);
      await current;
    },
  };
}
