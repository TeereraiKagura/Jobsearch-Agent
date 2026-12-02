import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { MODEL } from "../score/judge.js";
import type { JobCard, SearchConfig, Window } from "../types.js";

const Found = z.object({
  postings: z.array(
    z.object({
      title: z.string(),
      company: z.string(),
      location: z.string(),
      posted: z.string().nullable(),
      url: z.string(),
    }),
  ),
});

const LINKEDIN_ID = /linkedin\.com\/jobs\/view\/(?:[^/?#]*-)?(\d{8,})/;

/** Stable ID for a posting: the LinkedIn job ID, or a short hash of an off-LinkedIn URL. */
export function idForUrl(url: string): string {
  const m = url.match(LINKEDIN_ID);
  if (m) return m[1]!;
  let h = 0;
  for (const ch of url.split(/[?#]/)[0]!) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return `ext-${(h >>> 0).toString(36)}`;
}

/**
 * Fallback retrieval when no browser is available: one web-search call per track.
 * A posting is kept only if its URL came back in the actual search results, so the
 * model can't introduce a link it didn't see.
 */
export async function retrieveViaWebSearch(config: SearchConfig, window: Window, log = console.log): Promise<{ cards: JobCard[]; not_retrieved: string[] }> {
  const client = new Anthropic();
  const cards: JobCard[] = [];
  const notRetrieved: string[] = [];
  for (const track of config.tracks) {
    log(`Web search, Track ${track.id}: ${track.name}`);
    try {
      const messages: Anthropic.MessageParam[] = [
        {
          role: "user",
          content: `Find job postings in the United States or Canada (or remote in either) posted on or after ${window.since} for this search track: "${track.name}". Example searches: ${track.queries.map((q) => `(${q})`).join(" ; ")}.
Look at LinkedIn Jobs, company career pages, Greenhouse, Lever, Ashby, venturecapitalcareers.com.
Only include a posting if the page you found shows it is open and posted inside the window. Never guess.
Finish with one JSON code block: {"postings":[{"title","company","location","posted":"YYYY-MM-DD"|null,"url"}]}`,
        },
      ];
      const content: Anthropic.ContentBlock[] = [];
      // Server-tool turns can pause; resend with the partial turn appended to let it finish.
      for (let turn = 0; turn < 4; turn++) {
        const response = await client.messages.create({
          model: MODEL,
          max_tokens: 16000,
          output_config: { effort: "medium" },
          tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
          messages,
        });
        content.push(...response.content);
        if (response.stop_reason !== "pause_turn") break;
        messages.push({ role: "assistant", content: response.content });
      }
      const seenUrls = new Set<string>();
      let text = "";
      for (const block of content) {
        if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
          for (const r of block.content) seenUrls.add(r.url.split(/[?#]/)[0]!);
        } else if (block.type === "text") {
          text += block.text;
        }
      }
      const json = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].at(-1)?.[1] ?? text;
      const parsed = Found.safeParse(JSON.parse(json));
      if (!parsed.success) throw new Error("unparseable result");
      for (const p of parsed.data.postings) {
        const bare = p.url.split(/[?#]/)[0]!;
        if (!seenUrls.has(bare)) continue;
        const id = idForUrl(bare);
        cards.push({
          job_id: id,
          title: p.title,
          company: p.company,
          location: p.location,
          age_text: "",
          posted: /^\d{4}-\d{2}-\d{2}$/.test(p.posted ?? "") ? p.posted : null,
          early_applicant: false,
          url: id.startsWith("ext-") ? bare : config.search.canonical_job_url.replace("{job_id}", id),
          query: `web search: ${track.name}`,
          also_listed_in: [],
        });
      }
    } catch (err) {
      log(`  ! ${(err as Error).message}`);
      notRetrieved.push(`web search: ${track.name}`);
    }
  }
  // Web results without a date can't be checked against the window, so they're dropped.
  return { cards: cards.filter((c) => c.posted), not_retrieved: notRetrieved };
}
