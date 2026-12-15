/**
 * The content field (WF4 step 2): Tiptap with an @ mention list from `GET /query/search`. Created
 * with `injectCSS: false` (security design CSP). The text is kept as plain text, as U1 stores it;
 * each mention is reported so the editor adds a link to that item.
 */
import Mention from '@tiptap/extension-mention';
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useId, useRef, useState } from 'react';
import { api, query } from '../../lib/api.ts';

export interface Mentioned {
  itemId: string;
  title: string;
}
interface Suggest {
  items: Mentioned[];
  command(item: { id: string; label: string }): void;
}

/** Plain text into paragraphs (blank lines separate them). */
const toDoc = (text: string): JSONContent => ({
  type: 'doc',
  content: text.split(/\n{2,}/).map((p) => ({
    type: 'paragraph',
    ...(p ? { content: [{ type: 'text', text: p }] } : {}),
  })),
});

function mentionsIn(node: JSONContent, found: Mentioned[] = []) {
  if (node.type === 'mention' && node.attrs?.id)
    found.push({ itemId: String(node.attrs.id), title: String(node.attrs.label ?? node.attrs.id) });
  for (const child of node.content ?? []) mentionsIn(child, found);
  return found;
}

export function RichTextField({
  initial,
  onChange,
}: {
  initial: string;
  onChange(text: string, mentions: Mentioned[]): void;
}) {
  const labelId = useId();
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [active, setActive] = useState(0);
  const ref = useRef({ suggest, active, onChange });
  ref.current = { suggest, active, onChange };

  const editor = useEditor({
    injectCSS: false,
    content: toDoc(initial),
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': labelId,
        class: 'min-h-32 rounded-md border border-slate-400 px-3 py-2 dark:bg-slate-900',
      },
    },
    extensions: [
      StarterKit,
      Mention.configure({
        HTMLAttributes: { class: 'rounded bg-blue-100 px-0.5 dark:bg-blue-900' },
        suggestion: {
          char: '@',
          items: async ({ query: q }) => {
            if (!q) return [];
            try {
              const { data } = await api.get<{ results: { itemId: string; title: string }[] }>(
                `/query/search${query({ q, limit: 8 })}`,
              );
              return data.results.map((r) => ({ itemId: r.itemId, title: r.title }));
            } catch {
              return [];
            }
          },
          render: () => ({
            onStart: (p) => {
              setActive(0);
              setSuggest({ items: p.items as Mentioned[], command: p.command });
            },
            onUpdate: (p) => setSuggest({ items: p.items as Mentioned[], command: p.command }),
            onKeyDown: ({ event }) => {
              const s = ref.current.suggest;
              if (!s || s.items.length === 0) return false;
              if (event.key === 'ArrowDown') setActive((a) => Math.min(a + 1, s.items.length - 1));
              else if (event.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
              else if (event.key === 'Enter') {
                const item = s.items[ref.current.active];
                if (item) s.command({ id: item.itemId, label: item.title });
              } else if (event.key === 'Escape') setSuggest(null);
              else return false;
              return true;
            },
            onExit: () => setSuggest(null),
          }),
        },
      }),
    ],
    onUpdate: ({ editor: e }) =>
      ref.current.onChange(e.getText({ blockSeparator: '\n\n' }), mentionsIn(e.getJSON())),
  });

  return (
    <div className="mb-4">
      <span id={labelId} className="mb-1 block text-sm font-medium">
        Content
      </span>
      <EditorContent editor={editor} />
      <p className="mt-1 text-sm">Type @ to link another item.</p>
      {suggest && suggest.items.length > 0 ? (
        <ul
          role="listbox"
          aria-label="Items to mention"
          className="rounded border border-slate-300 dark:border-slate-700"
        >
          {suggest.items.map((item, i) => (
            <li
              key={item.itemId}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer px-3 py-1 ${i === active ? 'bg-slate-200 dark:bg-slate-800' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => suggest.command({ id: item.itemId, label: item.title })}
            >
              {item.title}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
