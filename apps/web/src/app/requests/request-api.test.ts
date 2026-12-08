import { describe, expect, it } from "vitest";
import { displayRequestText } from "./request-api";

describe("displayRequestText", () => {
  it("removes a stored seed marker from the start of request text", () => {
    expect(displayRequestText("[Synthetic demo] Flood response")).toBe(
      "Flood response"
    );
    expect(displayRequestText("[synthetic demo] Flood response")).toBe(
      "Flood response"
    );
  });

  it("preserves ordinary text and handles missing values", () => {
    expect(displayRequestText("Flood response")).toBe("Flood response");
    expect(displayRequestText(null)).toBe("");
  });
});
