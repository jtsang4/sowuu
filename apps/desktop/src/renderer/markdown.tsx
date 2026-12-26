import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { t } from "./i18n.ts";
import { Button } from "./ui.tsx";

const FIRST = 40_000;

/** Raw HTML in the text is shown as text, and images load only from the resource itself. */
export const Markdown = memo(function Markdown(props: {
  text: string;
  uri: string;
  open: (uri: string) => void;
}) {
  const [all, setAll] = useState(false);
  const { text, uri } = props;
  const cut = all || text.length <= FIRST ? text.length : text.lastIndexOf("\n", FIRST);
  const base = uri.replace("sowuu://", "sowuu-file://");
  return (
    <div className="prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => (/^(https?|mailto|sowuu):|^[^:]*$/i.test(url) ? url : "")}
        components={{
          a: ({ href = "", children }) => (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault();
                if (href.startsWith("sowuu://")) props.open(href);
                else if (/^(https?|mailto):/i.test(href)) void window.sowuu.openLink(href);
              }}
            >
              {children}
            </a>
          ),
          img: ({ src = "", alt }) =>
            /^[a-z]+:/i.test(src) ? (
              <span className="text-muted">[{alt || src}]</span>
            ) : (
              <img src={`${base}/${src.replace(/^\.\//, "")}`} alt={alt} loading="lazy" />
            ),
        }}
      >
        {text.slice(0, cut)}
      </ReactMarkdown>
      {cut < text.length && (
        <Button onClick={() => setAll(true)}>
          {t("Show the rest ({n} characters)", { n: (text.length - cut).toLocaleString() })}
        </Button>
      )}
    </div>
  );
});
