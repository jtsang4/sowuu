import { marked, type Token } from "marked";
import { expect, test } from "vite-plus/test";
import { decode, type Extra, linkDefinitions, withoutHtml } from "../src/html.ts";

/** Written like HTML, to compare it at a glance. Only the test does that. */
function show(tokens: Token[]): string {
  return (withoutHtml(tokens) as (Token | Extra)[])
    .map((token) => {
      const inside = "tokens" in token && token.tokens ? show(token.tokens) : "";
      if (token.type === "element") return `<${token.name}>${inside}</${token.name}>`;
      if (token.type === "link") return `<a ${token.href}>${inside}</a>`;
      if (token.type === "image") return `<img ${token.href} ${token.text}>`;
      if (token.type === "code") return `<pre>${token.text}</pre>`;
      if (token.type === "paragraph") return `<P>${inside}</P>`;
      if (token.type === "space" || token.type === "def") return "";
      return inside || ("text" in token ? (token.text as string) : "");
    })
    .join("");
}
const html = (text: string) => show(marked.lexer(text)).replace(/\s*\n\s*/g, " ");

test("HTML in Markdown becomes tokens", () => {
  expect(
    html(
      '<div align="center">\n<h1>Polka</h1>\n<a href="https://x.com/?a=1&amp;b=2"><img src="https://x.com/b.svg" alt="CI"></a>\n</div>',
    ),
  ).toBe("<div> <h1>Polka</h1> <a https://x.com/?a=1&b=2><img https://x.com/b.svg CI></a> </div>");
  expect(html("a <b>b</b><br>x<sup>2</sup> &copy;")).toBe(
    "<P>a <strong>b</strong><br></br>x<sup>2</sup> &copy;</P>",
  );
  // Markdown between two blocks of HTML.
  expect(html("<details><summary>More</summary>\n\nsome **text**\n\n</details>\n\nend")).toBe(
    "<details><summary>More</summary><P>some text</P></details><P>end</P>",
  );
  expect(html("<pre>\na &lt;b&gt;\n</pre>")).toBe("<pre>a <b></pre>");
  expect(html("<ul><li>one<li>two</ul>")).toContain("one");
  expect(html("<table><tr><td>1</td></tr></table>")).toBe("<table><tr><td>1</td></tr></table>");
});

test("HTML can neither run nor load anything", () => {
  expect(
    html('a <script>alert("1 < 2")</script>\n\n<style>p { color: red }</style>\n\nb'),
  ).not.toMatch(/alert\(|color|<s/);
  expect(html('<p onclick="x()" style="top: 0">text</p>')).toBe("<p>text</p>");
  expect(html('a <img src="https://x.com/pixel.gif"> <iframe src="https://x.com"></iframe>')).toBe(
    "<P>a  </P>",
  );
  expect(html('<p align="center">\n<a href="/"><img src="https://x.com/a.png"></a>\n</p>')).toBe(
    "",
  );
  expect(html("a <!-- hidden --> b")).toBe("<P>a  b</P>");
});

test("what only looks like HTML stays text", () => {
  expect(html("run <name> with <b")).toBe("<P>run <name> with <b</P>");
  expect(html("the <title> of a <div> here")).toBe("<P>the <title> of a <div> here</P>");
  expect(html("</div> 1 < 2")).toContain("1 < 2");
  expect(html("Array<string> and `<b>x</b>`")).toBe("<P>Array<string> and <b>x</b></P>");
});

test("reads character references and definitions of links", () => {
  expect(decode("&amp;nbsp; &nbsp;| &#8212; &#x2014; &unknown; &#0;")).toBe(
    "&nbsp; \u00a0| — — &unknown; \ufffd",
  );
  expect(linkDefinitions("text\n[npm]: https://npm.com\n[ ] no\n  [b c]: <x y> 'z'")).toBe(
    "[npm]: https://npm.com\n  [b c]: <x y> 'z'",
  );
});

test("text made to be slow is not", () => {
  const n = 100_000;
  const hard = [
    "<a ",
    "<a b",
    "<a b= ",
    "<script>",
    "<div>",
    "<script></script ",
    "<!--",
    "<!",
    "<?",
    "<![CDATA[",
    "<b>x",
    "<a b c",
    "&#",
    "[a]: ",
    "</b>",
  ];
  const spaces = [`<a${" ".repeat(n)}`, `<a b${" ".repeat(n)}=`, `<div${" b".repeat(n)}"`];
  for (const text of [...hard.map((part) => part.repeat(n / part.length)), ...spaces]) {
    const token = { type: "html", raw: text, text, block: true } as Token;
    const start = performance.now();
    withoutHtml([token]);
    decode(text);
    linkDefinitions(text);
    expect(performance.now() - start, text.slice(0, 20)).toBeLessThan(1000);
  }
});
