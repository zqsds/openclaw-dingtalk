export function preprocessDingTalkMarkdown(input: string): string {
  const lines = input.split("\n");
  let inCodeBlock = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
    }
    if (inCodeBlock) {
      continue;
    }
    const leadingSpaces = line.length - line.trimStart().length;
    if (leadingSpaces > 0) {
      lines[index] = `${"\u00A0".repeat(leadingSpaces)}${line.slice(leadingSpaces)}`;
    }
  }

  let output = "";
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const next = lines[index + 1] ?? null;
    output += line;
    if (next === null) {
      continue;
    }
    if (line !== "" && next !== "") {
      output += "  \n";
    } else {
      output += "\n";
    }
  }
  return output;
}
