/**
 * Owner picker (WF4 step 2; CC5): a combobox over `GET /directory?q=`, asked 300 ms after typing
 * pauses. A Reader (or a group of Readers) is listed but cannot be picked, and says why (AC6.3.2).
 * A blank owner is allowed: "Will be unowned" (AC2.1.3).
 */
import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { FieldError, Input, Label } from '../../components/ui/field.tsx';
import { api, query } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';

export interface Owner {
  kind: 'user' | 'group';
  id: string;
  name: string;
}
interface Entry {
  kind: 'person' | 'group';
  id: string;
  name: string;
  canOwn: boolean;
}

export const DIRECTORY_DELAY_MS = 300;

export function OwnerPicker({
  owner,
  onChange,
  error,
}: {
  owner: Owner | null;
  onChange(owner: Owner | null): void;
  error?: string | undefined;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [active, setActive] = useState(0);
  const [failure, setFailure] = useState('');

  useEffect(() => {
    setEntries(null);
    if (!text.trim()) return;
    const t = setTimeout(() => {
      api.get<{ entries: Entry[] }>(`/directory${query({ q: text.trim() })}`).then(
        ({ data }) => {
          setFailure('');
          setEntries(data.entries);
          setActive(0);
        },
        (e: unknown) => setFailure(problemMessage(e)),
      );
    }, DIRECTORY_DELAY_MS);
    return () => clearTimeout(t);
  }, [text]);

  const pick = (e: Entry) => {
    if (!e.canOwn) return;
    onChange({ kind: e.kind === 'person' ? 'user' : 'group', id: e.id, name: e.name });
    setText('');
    setEntries(null);
  };
  const open = entries !== null;
  const onKey = (event: KeyboardEvent) => {
    if (!entries) return;
    if (event.key === 'ArrowDown') setActive((a) => Math.min(a + 1, entries.length - 1));
    else if (event.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
    else if (event.key === 'Enter' && entries[active]) pick(entries[active]);
    else if (event.key === 'Escape') setEntries(null);
    else return;
    event.preventDefault();
  };

  return (
    <div className="mb-4">
      <Label htmlFor={`${id}-input`}>Owner</Label>
      <p className="mb-1 text-sm">{owner ? `Owner: ${owner.name}` : 'Will be unowned'}</p>
      {owner ? (
        <Button variant="outline" className="mb-2" onClick={() => onChange(null)}>
          Remove owner
        </Button>
      ) : null}
      <Input
        id={`${id}-input`}
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        {...(open && entries[active] ? { 'aria-activedescendant': `${id}-opt-${active}` } : {})}
        {...(error ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {})}
        placeholder="Type a name"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      {open ? (
        entries.length === 0 ? (
          <p className="text-sm">Nobody matches.</p>
        ) : (
          <ul
            id={`${id}-list`}
            role="listbox"
            aria-label="People and groups"
            className="rounded border border-slate-300 dark:border-slate-700"
          >
            {entries.map((e, i) => (
              <li
                key={`${e.kind}:${e.id}`}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={i === active}
                aria-disabled={!e.canOwn}
                className={`cursor-pointer px-3 py-1 ${i === active ? 'bg-slate-200 dark:bg-slate-800' : ''} ${e.canOwn ? '' : 'opacity-70'}`}
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() => pick(e)}
              >
                {e.name}
                {e.kind === 'group' ? ' (group)' : ''}
                {e.canOwn ? '' : ' — Readers cannot own items'}
              </li>
            ))}
          </ul>
        )
      ) : null}
      <FieldError id={`${id}-error`} message={error || failure} />
    </div>
  );
}
