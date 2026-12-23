import Anthropic from "@anthropic-ai/sdk";
import type { Ask } from "./agent.ts";

/** Asks the Claude API. The SDK reads the key or sign-in from the environment. */
export function claude(): Ask {
  let client: Anthropic | undefined;
  return async (request) => {
    client ??= new Anthropic();
    for (let retries = 0; ; retries++) {
      try {
        // Streamed, so a long answer does not time out.
        return await client.beta.messages.stream(request).finalMessage();
      } catch (error) {
        // Asked again when a tool input cannot be parsed or the connection drops.
        const final = error instanceof Anthropic.APIError || error instanceof Anthropic.CredentialsError;
        if (final || retries >= 2) throw error;
      }
    }
  };
}
