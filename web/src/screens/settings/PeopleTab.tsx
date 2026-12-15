/**
 * People and roles (WF5; US6.3 to US6.5): change a role, deactivate with a reason after seeing
 * what the person owns (CC6), reactivate, invite, the pending invitations (CC12) with resend and
 * cancel, and the groups with their role and size.
 */
import { useState } from 'react';
import { useApp } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { ConfirmDialog } from '../../components/ui/dialog.tsx';
import { ErrorText, LiveStatus, Select } from '../../components/ui/field.tsx';
import { api } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';
import { InviteForm, ROLES } from './forms.tsx';

interface User {
  userId: string;
  name: string;
  email: string;
  role: string;
  status: string;
}
interface Invitation {
  invitationId: string;
  email: string;
  role: string;
  sentAt: string;
  expiresAt: string;
}
interface Ownership {
  itemCount: number;
  items: { itemId: string; title: string }[];
  waitingProposalCount: number;
}

function OwnershipText({ userId, name }: { userId: string; name: string }) {
  const own = useResource<Ownership>(`/users/${userId}/ownership`);
  if (own.error) return <span>{problemMessage(own.error)}</span>;
  if (!own.data) return <span>Checking what {name} owns…</span>;
  const { itemCount, items, waitingProposalCount } = own.data;
  return (
    <span>
      <span className="block">
        {name} owns {itemCount} {itemCount === 1 ? 'item' : 'items'}
        {items.length ? `: ${items.map((i) => i.title).join(', ')}` : ''}
        {itemCount > items.length ? ` and ${itemCount - items.length} more` : ''}. They become
        unowned.
      </span>
      <span className="block">
        {waitingProposalCount} {waitingProposalCount === 1 ? 'proposal waits' : 'proposals wait'}{' '}
        for their approval.
      </span>
    </span>
  );
}

export function PeopleTab() {
  const { me } = useApp();
  const users = useResource<{ users: User[] }>('/users?limit=200');
  const invitations = useResource<{ invitations: Invitation[] }>('/invitations?limit=50');
  const groups = useResource<{
    groups: { groupId: string; name: string; role: string; memberUserIds: string[] }[];
  }>('/groups');
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const [deactivating, setDeactivating] = useState<User | null>(null);

  const run = async (call: () => Promise<unknown>, done: string, reload: () => Promise<void>) => {
    setFailure('');
    try {
      await call();
      setStatus(done);
      await reload();
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      <section aria-labelledby="people-heading">
        <h2 id="people-heading" className="mb-2 font-semibold">
          People
        </h2>
        {users.error ? <ErrorText>{problemMessage(users.error)}</ErrorText> : null}
        <table className="w-full text-left">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Role</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {(users.data?.users ?? []).map((u) => (
              <tr key={u.userId} aria-label={u.name}>
                <th scope="row">{u.name}</th>
                <td>{u.email}</td>
                <td>
                  <Select
                    aria-label={`Role for ${u.name}`}
                    value={u.role}
                    disabled={u.userId === me.id || u.status !== 'active'}
                    onChange={(e) =>
                      void run(
                        () => api.patch(`/users/${u.userId}`, { role: e.target.value }),
                        `${u.name} is now ${e.target.value}.`,
                        users.reload,
                      )
                    }
                  >
                    {ROLES.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </Select>
                </td>
                <td>{u.status === 'active' ? 'Active' : 'Deactivated'}</td>
                <td>
                  {u.userId === me.id ? null : u.status === 'active' ? (
                    <Button variant="outline" onClick={() => setDeactivating(u)}>
                      Deactivate<span className="sr-only"> {u.name}</span>
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      onClick={() =>
                        void run(
                          () => api.patch(`/users/${u.userId}`, { status: 'active' }),
                          `${u.name} is active again.`,
                          users.reload,
                        )
                      }
                    >
                      Reactivate<span className="sr-only"> {u.name}</span>
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section aria-labelledby="invite-heading">
        <h2 id="invite-heading" className="mb-2 font-semibold">
          Invite a person
        </h2>
        <InviteForm onInvited={() => void invitations.reload()} />
      </section>
      <section aria-label="Pending invitations">
        <h2 className="mb-2 font-semibold">Pending invitations</h2>
        {invitations.data?.invitations.length === 0 ? <p>None.</p> : null}
        <ul className="flex flex-col gap-2">
          {(invitations.data?.invitations ?? []).map((i) => (
            <li key={i.invitationId}>
              {i.email} · {i.role} · expires {new Date(i.expiresAt).toLocaleDateString()}{' '}
              <Button
                variant="outline"
                onClick={() =>
                  void run(
                    () => api.post(`/invitations/${i.invitationId}/resend`, {}),
                    `Invitation to ${i.email} sent again.`,
                    invitations.reload,
                  )
                }
              >
                Resend<span className="sr-only"> to {i.email}</span>
              </Button>{' '}
              <Button
                variant="outline"
                onClick={() =>
                  void run(
                    () => api.delete(`/invitations/${i.invitationId}`),
                    `Invitation to ${i.email} cancelled.`,
                    invitations.reload,
                  )
                }
              >
                Cancel<span className="sr-only"> invitation to {i.email}</span>
              </Button>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="groups-heading">
        <h2 id="groups-heading" className="mb-2 font-semibold">
          Groups
        </h2>
        <ul>
          {(groups.data?.groups ?? []).map((g) => (
            <li key={g.groupId}>
              {g.name} · {g.role} · {g.memberUserIds.length}{' '}
              {g.memberUserIds.length === 1 ? 'member' : 'members'}
            </li>
          ))}
        </ul>
      </section>
      {/* PATCH /users (U2) takes no reason, so this confirms rather than asking for one. */}
      <ConfirmDialog
        open={deactivating !== null}
        onOpenChange={(open) => !open && setDeactivating(null)}
        title={`Deactivate ${deactivating?.name ?? ''}?`}
        description={
          deactivating ? (
            <OwnershipText userId={deactivating.userId} name={deactivating.name} />
          ) : (
            ''
          )
        }
        confirmLabel="Deactivate"
        onConfirm={() => {
          const u = deactivating;
          if (!u) return;
          void run(
            () => api.patch(`/users/${u.userId}`, { status: 'deactivated' }),
            `${u.name} is deactivated.`,
            users.reload,
          );
        }}
      />
    </div>
  );
}
