import { describe, expect, it } from "vitest";
import { preprocessDingTalkMarkdown } from "./markdown.js";

describe("preprocessDingTalkMarkdown", () => {
  it("forces markdown line breaks between non-empty lines", () => {
    expect(preprocessDingTalkMarkdown("a\nb")).toBe("a  \nb");
  });

  it("preserves blank lines", () => {
    expect(preprocessDingTalkMarkdown("a\n\nb")).toBe("a\n\nb");
  });

  it("keeps code blocks untouched except wrapper lines", () => {
    expect(preprocessDingTalkMarkdown("```\n  x\n```\nnext")).toBe("```  \n  x  \n```  \nnext");
  });
});
