import { describe, expect, it } from "vitest";
import { roomFiles } from "../live/room-files.js";
import { personaProvenanceUseProblem, type PersonaProvenance } from "../index.js";

const people = ["Duda", "Rafa", "Gabi", "Renan"].map((name) => ({ name, role: "connector" as const, goal: "Pass the night." }));
const examplesOf = (text: string): string[] => (text.split("## Style Examples\n")[1] ?? "").split("\n\n")[0]!.split("\n").map((l) => l.replace(/^- /, ""));

describe("roomFiles style examples", () => {
  it("gives a pt-BR scene Portuguese examples, and two people of one temperament different ones", () => {
    const { personas } = roomFiles({ title: "Sexta no bar", situation: "Uma noite no bar.", people, language: "pt-BR" });
    const sets = personas.map((p) => examplesOf(p.text));
    for (const set of sets) {
      expect(set).toHaveLength(3);
      expect(set.join(" ")).not.toMatch(/Can we hear everyone out|take this one step/);
    }
    expect(new Set(sets.map((s) => s.join("|"))).size).toBeGreaterThan(1);
    expect(sets[0]).not.toEqual(sets[1]);
  });

  it("keeps the English examples for an English scene", () => {
    const { personas } = roomFiles({ title: "Friday", situation: "A night at the bar.", people, language: "en" });
    expect(examplesOf(personas[0]!.text)).toEqual(["Can we hear everyone out?", "I think we want the same thing.", "Let's take this one step at a time."]);
  });
});

describe("roomFiles message length", () => {
  const frontmatter = (text: string): string => text.split("---")[1] ?? "";

  it("writes messageLength: short into every persona unless the draft says otherwise", () => {
    const { personas } = roomFiles({ title: "Sexta no bar", situation: "Uma noite no bar.", people: [...people.slice(0, 3), { ...people[3]!, messageLength: "medium" as const, speed: "slow" as const }], language: "pt-BR" });
    for (const p of personas.slice(0, 3)) expect(frontmatter(p.text)).toContain('"messageLength":"short"');
    expect(frontmatter(personas[3]!.text)).toContain('"messageLength":"medium"');
    expect(frontmatter(personas[3]!.text)).toContain('"responseDelayMs":[2500,8000]');
    expect(frontmatter(personas[0]!.text)).not.toContain("responseDelayMs");
  });
});

describe("roomFiles generated provenance", () => {
  const provenanceOf = (text: string): PersonaProvenance => {
    const line = /^provenance: (.+)$/m.exec(text)?.[1];
    if (line === undefined) throw new Error("frontmatter provenance line missing");
    const parsed: PersonaProvenance = JSON.parse(line);
    return parsed;
  };

  const drafted = () => roomFiles({
    title: "The borrowed umbrella",
    situation: "Two fictional colleagues fight over an umbrella after a warehouse shift.",
    language: "en",
    people: [
      {
        name: "Avery Fiction", role: "connector" as const, goal: "Leave with the umbrella.",
        identity: "A fictional inventory lead who hates being soaked before the bus arrives.",
        voice: "Exact, tired, and conciliatory until cornered.",
        lines: ["I wrote my initials inside the flap.", "Nobody is calling you a thief.", "Just look at the tag."],
        obstacle: "The umbrella disappears from the hook.", method: "Reconstructs who left the room first.",
      },
      {
        name: "Blair Fiction", role: "skeptic" as const, goal: "Prove the umbrella is theirs.",
        identity: "A fictional packer who bought a nearly identical umbrella last week.",
        voice: "Dry, clipped, and suspicious of convenient memory.",
        lines: ["That proves nothing.", "Mine had the same bent rib.", "Say what you actually saw."],
        triggers: [{ trigger: "Someone appeals to feelings instead of evidence.", behavior: "Asks for one concrete fact." }],
      },
    ],
  });

  it("marks unverified real-person-shaped fictional drafts with unknown origin, no transformation, conservative sensitivity, and no use permissions", () => {
    const { personas } = drafted();
    expect(personas).toHaveLength(2);
    const stamps = new Set<string>();
    for (const persona of personas) {
      const provenance = provenanceOf(persona.text);
      expect(provenance).toMatchObject({
        schemaVersion: 1,
        originKind: "unknown",
        status: "active",
        authoredBy: "room user (unverified)",
        sourceRefs: [
          { kind: "author_notes", ref: "roomFiles:user-unverified-draft-fields:v1", consentStatus: "unknown" },
          { kind: "program_generated", ref: "roomFiles:fixed-role-scaffold:v1", consentScope: "none", consentStatus: "not_applicable" },
        ],
        transformation: { method: "none", identifiersRemoved: false, incidentsRemovedOrFictionalized: false, relationshipGraphFictionalized: false, styleParaphrased: false },
        sensitivity: { psychologicalInferences: true, relationshipInferences: true, incidentReferences: true, directStyleEvidence: true },
        permissions: { mayUseInLocalResearch: false, mayUseInPublishedArtifacts: false, mayUseInHumanDeployment: false },
        decisionRefs: [],
      });
      expect(provenance["createdAt"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(provenance["updatedAt"]).toBe(provenance["createdAt"]);
      expect(provenance["createdAt"]).not.toBe("2026-12-06T00:00:00.000Z");
      expect(provenance["sourceRefs"][0]).not.toHaveProperty("consentScope");
      expect(provenance["sourceRefs"][0]).not.toHaveProperty("consentUses");
      stamps.add(provenance["createdAt"]);
    }
    expect(stamps.size).toBe(1);
  });

  it("passes only local mock inspection and fails every real use mode closed", () => {
    const provenance = provenanceOf(drafted().personas[0]!.text);
    expect(personaProvenanceUseProblem(provenance, "local_mock")).toBeUndefined();
    expect(personaProvenanceUseProblem(provenance, "research_local")).toContain("not cleared for local research use");
    expect(personaProvenanceUseProblem(provenance, "published")).toContain("not cleared for published artifacts");
    expect(personaProvenanceUseProblem(provenance, "human_deployment")).toContain("not cleared for human deployment");
    expect(personaProvenanceUseProblem(provenance, "provider_egress", { nonLocalProvider: true })).toContain("unknown provenance");
  });
});

