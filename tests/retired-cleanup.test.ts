import { describe, expect, it } from "vitest";
import {
  classifyImages,
  imageReferences,
  ownsRepository,
  revisionKeys,
} from "../apps/admin-api/src/retired-cleanup";

const image = (id: string, tags: string[], digests: string[] = []) => ({ id, tags, digests, size: 10 });

describe("ownsRepository", () => {
  it("accepts the project repository and its services", () => {
    expect(ownsRepository("ps-photos", "photos", [])).toBe(true);
    expect(ownsRepository("ps-photos-web", "photos", [])).toBe(true);
    expect(ownsRepository("ps-photosx", "photos", [])).toBe(false);
    expect(ownsRepository("postgres", "photos", [])).toBe(false);
  });
  it("leaves repositories of projects with a longer name", () => {
    expect(ownsRepository("ps-photos-dev-web", "photos", ["photos-dev"])).toBe(false);
    expect(ownsRepository("ps-photos-web", "photos", ["photos-dev"])).toBe(true);
  });
});

describe("classifyImages", () => {
  const base = {
    name: "photos",
    others: ["docs"],
    inUse: new Set<string>(),
    ownReferences: [],
    otherState: "",
  };
  it("marks exclusive images and explains protected ones", () => {
    const result = classifyImages({
      ...base,
      inUse: new Set(["sha256:b"]),
      otherState: "image ps-photos-old:1",
      images: [
        image("sha256:a", ["ps-photos-web:latest"]),
        image("sha256:b", ["ps-photos-api:latest"]),
        image("sha256:c", ["ps-photos-web:v1", "nginx:latest"]),
        image("sha256:d", ["ps-photos-old:1"]),
        image("sha256:e", ["ps-docs-web:latest"]),
        image("sha256:f", ["postgres:17"]),
      ],
    });
    expect(result.map((row) => [row.id, row.exclusive])).toEqual([
      ["sha256:a", true],
      ["sha256:b", false],
      ["sha256:c", false],
      ["sha256:d", false],
    ]);
  });
  it("includes digest references and compose project images", () => {
    const digest = "redis@sha256:" + "1".repeat(64);
    const result = classifyImages({
      ...base,
      ownReferences: [digest],
      project: "private-server-0123456789abcdef",
      images: [
        image("sha256:r", [], [digest]),
        image("sha256:s", ["private-server-0123456789abcdef-app:latest"]),
      ],
    });
    expect(result.every((row) => row.exclusive)).toBe(true);
    expect(result).toHaveLength(2);
  });
});

describe("recovery images", () => {
  it("owns rollback tags referenced by its own state, unless another project references them", () => {
    const tag = "ps-recovery-photos-web:" + "c".repeat(24);
    const state = JSON.stringify({ services: { web: { image: tag, pull_policy: "never" } } });
    const ownReferences = imageReferences(state);
    expect(ownReferences).toEqual([tag]);
    const images = [
      image("sha256:t", [tag, "ps-photos-web:latest"]),
      image("sha256:u", ["ps-recovery-docs-web:" + "d".repeat(24)]),
    ];
    const mine = classifyImages({
      name: "photos",
      others: ["docs"],
      inUse: new Set(),
      ownReferences,
      otherState: "",
      images,
    });
    expect(mine.map((row) => [row.id, row.exclusive])).toEqual([["sha256:t", true]]);
    const shared = classifyImages({
      name: "photos",
      others: ["docs"],
      inUse: new Set(),
      ownReferences,
      otherState: tag,
      images,
    });
    expect(shared[0]?.exclusive).toBe(false);
  });
});

describe("revisionKeys", () => {
  it("extracts commit and archive hashes", () => {
    const key = "a".repeat(40) + "-" + "b".repeat(64);
    expect([...revisionKeys(`{"revision":"${key}","x":"${key}"}`)]).toEqual([key]);
  });
});
