/**
 * Says on a connection that it runs, then stays until the other side closes the connection:
 *
 *     deno run --no-prompt --allow-net=127.0.0.1 stay.ts <port> [ignore | clean-up]
 *
 * The last argument is what it does at Ctrl+C: ignore it, as a program without a console does, or
 * take a second to clean up and return 9.
 */

async function main(): Promise<void> {
  const [port, atCtrlC] = Deno.args;
  if (atCtrlC === "ignore") Deno.addSignalListener("SIGINT", () => {});
  if (atCtrlC === "clean-up") {
    Deno.addSignalListener("SIGINT", () => setTimeout(() => Deno.exit(9), 1000));
  }
  const connection = await Deno.connect({ hostname: "127.0.0.1", port: Number(port) });
  await connection.write(new TextEncoder().encode("x"));
  try {
    await connection.read(new Uint8Array(1));
  } catch {
    // Every error here means that the other side has closed the connection.
  }
  Deno.exit(0);
}

if (import.meta.main) await main();
