import { buildMechInterpStarter } from "@curricula/core";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MathMarkdown } from "../src/components/MathMarkdown";

afterEach(() => {
  cleanup();
});

describe("MathMarkdown — R07 cloze hide/reveal, R08 currency-safe KaTeX, & bold/italic safety", () => {
  it("R07: hides cloze answer completely in hidden mode and renders [ ... ]", () => {
    const { container } = render(
      <MathMarkdown
        content="The residual stream is {{c1::additive}} across layers."
        clozeMode="hidden"
        activeClozeIndex={1}
      />,
    );

    expect(container.textContent).toContain("[ ... ]");
    expect(container.textContent).not.toContain("additive");
    expect(container.innerHTML).not.toContain("additive");
  });

  it("R07: renders cloze hint in hidden mode without leaking the answer", () => {
    const { container } = render(
      <MathMarkdown
        content="The {{c1::QK circuit::routing matrix}} selects where to attend."
        clozeMode="hidden"
        activeClozeIndex={1}
      />,
    );

    expect(container.textContent).toContain("[ routing matrix ]");
    expect(container.textContent).not.toContain("QK circuit");
    expect(container.innerHTML).not.toContain("QK circuit");
  });

  it("R07: reveals cloze answer cleanly in revealed mode", () => {
    const { container } = render(
      <MathMarkdown
        content="The residual stream is {{c1::additive}} across layers."
        clozeMode="revealed"
        activeClozeIndex={1}
      />,
    );

    const revealedEl = container.querySelector('[data-cloze="revealed"]');
    expect(revealedEl).not.toBeNull();
    expect(revealedEl?.textContent).toBe("additive");
    expect(container.textContent).not.toContain("[ ... ]");
  });

  it("R07: hides LaTeX math inside cloze until revealed", () => {
    const hidden = render(
      <MathMarkdown
        content="Energy-mass relation is {{c1::$E = mc^2$}} in relativity."
        clozeMode="hidden"
      />,
    );
    expect(hidden.container.textContent).toContain("[ ... ]");
    expect(hidden.container.innerHTML).not.toContain("mc");
    expect(hidden.container.querySelectorAll(".katex").length).toBe(0);

    cleanup();

    const revealed = render(
      <MathMarkdown
        content="Energy-mass relation is {{c1::$E = mc^2$}} in relativity."
        clozeMode="revealed"
      />,
    );
    expect(revealed.container.querySelectorAll(".katex").length).toBe(1);
    expect(revealed.container.querySelector('[data-cloze="revealed"]')).not.toBeNull();
  });

  it("R08: renders $5 and $10 and $4096 as literal text while rendering $E = mc^2$ in KaTeX", () => {
    const { container } = render(
      <MathMarkdown content="Costs $5 and $10, while $E = mc^2$ and $4096" />,
    );

    const katexNodes = container.querySelectorAll(".katex");
    expect(katexNodes.length).toBe(1);
    expect(katexNodes[0]?.textContent).toContain("E");
    expect(katexNodes[0]?.textContent).toContain("mc");

    expect(container.textContent).toContain("Costs $5 and $10, while ");
    expect(container.textContent).toContain(" and $4096");
  });

  it("R08: produces zero KaTeX elements for currency-only prose", () => {
    const { container } = render(
      <MathMarkdown content="Prices are $5, $10, and $15 (context budget $4096)." />,
    );

    expect(container.querySelectorAll(".katex").length).toBe(0);
    expect(container.textContent).toContain("$5, $10, and $15 (context budget $4096)");
  });

  it("renders **bold**, *italic*, nested formatting, and full starter reading/flashcards without looping", () => {
    const nested = render(
      <MathMarkdown content="An **induction head** attends (*where*) using **nested *italic* and `code`**." />,
    );
    expect(nested.container.querySelectorAll("strong").length).toBe(2);
    expect(nested.container.querySelectorAll("em").length).toBe(2);
    expect(nested.container.querySelector("code")?.textContent).toBe("code");
    cleanup();

    const starter = buildMechInterpStarter();
    const readingRender = render(<MathMarkdown content={starter.reading.contentMd} />);
    expect(readingRender.container.querySelectorAll("strong").length).toBeGreaterThanOrEqual(2);
    expect(readingRender.container.querySelectorAll("em").length).toBeGreaterThanOrEqual(2);
    expect(readingRender.container.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(4);
    cleanup();

    for (const card of starter.flashcards) {
      const cardRender = render(
        <MathMarkdown
          content={`${card.frontMd}\n\n${card.backMd}\n\n${card.explanationMd ?? ""}`}
          clozeMode="revealed"
          activeClozeIndex={card.clozeIndex ?? 1}
        />,
      );
      expect(cardRender.container.textContent?.trim().length).toBeGreaterThan(0);
      cleanup();
    }
  });

  it("escapes untrusted HTML and blocks javascript: URLs", () => {
    const { container } = render(
      <MathMarkdown content="<script>alert(1)</script> and [click](javascript:alert(1))" />,
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });
});
