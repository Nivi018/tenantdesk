import { StrictMode, useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import "./index.css";

type Role = "admin" | "member";
type CompanySummary = { id: string; name: string; role: Role };
type Me = { user: { id: string; name: string; email: string } | null; companies: CompanySummary[]; demoAvailable: boolean };
type Invitation = { id: string; email: string; role: Role; expiresAt: string };
type Company = CompanySummary & {
  members: { id: string; name: string; email: string; role: Role }[];
  invitations: Invitation[];
  permissions: { tasksWritable: boolean; teamWritable: boolean };
  billing: { mode: "stripe" | "demo" | "unavailable"; status: string; cancelScheduled: boolean; portalAvailable: boolean };
};
type InvitePreview = { email: string; company: string; role: Role; existing: boolean };

const labels: Record<Role, string> = { admin: "Administrador", member: "Miembro" };
const billingLabels: Record<string, string> = {
  inactive: "Sin suscripción", active: "Activa", canceled: "Cancelada", trialing: "En periodo de prueba",
  past_due: "Pago pendiente", unpaid: "Impagada", incomplete: "Incompleta", incomplete_expired: "Vencida", paused: "En pausa",
};
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : "Ocurrió un error.";
class RequestError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

async function request<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok) throw new RequestError(result?.error ?? result?.message ?? "No se pudo conectar con TenantDesk.", result?.code);
  return result as T;
}
const product = <T,>(path: string, body?: object) => request<T>(`/api/product${path}`, body);
const signIn = (email: string, password: string) => request("/api/auth/sign-in/email", {
  email, password, callbackURL: `${window.location.origin}/?account=verified`,
});
const signOut = () => request("/api/auth/sign-out", {});
const fieldValue = (data: FormData, key: string) => String(data.get(key) ?? "");
const inviteFromUrl = () => new URLSearchParams(window.location.hash.slice(1)).get("invite") ?? "";

function Field({ name, label, ...props }: React.ComponentProps<typeof Input> & { name: string; label: string }) {
  return <div className="field"><Label htmlFor={name}>{label}</Label><Input id={name} name={name} required {...props} /></div>;
}

function Feedback({ message }: { message: string }) {
  return message ? <p role="alert" className="feedback">{message}</p> : null;
}

function Tag({ children, good = false }: { children: ReactNode; good?: boolean }) {
  return <span className={`tag${good ? " tag-good" : ""}`}>{children}</span>;
}

function Brand() {
  return <div className="brand"><span className="brand-mark" aria-hidden="true">T</span><span>TenantDesk</span></div>;
}

function AuthScreen({ token, user, done, clear, demoAvailable }: {
  token: string; user: Me["user"]; done: (id?: string) => Promise<void>; clear: (verify?: boolean) => void; demoAvailable: boolean;
}) {
  const [link] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return { view: params.get("account"), resetToken: params.get("token"), failed: !!params.get("error") };
  });
  const [mode, setMode] = useState<"login" | "register" | "recover" | "reset">(link.view === "reset" && !token ? "reset" : "login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const verificationNotice = "Abre el enlace que enviamos a tu correo y luego vuelve a iniciar sesión.";
  const [notice, setNotice] = useState(link.view === "verified" && !link.failed ? "Correo verificado. Ya puedes iniciar sesión."
    : link.view === "awaiting" ? verificationNotice : "");
  const [awaitingVerification, setAwaitingVerification] = useState(link.view === "awaiting");
  const invite = useQuery({ queryKey: ["invite", token], enabled: !!token, queryFn: () => product<InvitePreview>("/invitation", { token }) });
  const preview = invite.data;
  const registering = !token && mode === "register";
  const newInvite = !!token && !!preview && !preview.existing && !user;
  const recovering = !token && mode === "recover";
  const resetting = !token && mode === "reset";
  useEffect(() => {
    if (!link.view) return;
    const url = new URL(window.location.href);
    for (const key of ["account", "token", "error"]) url.searchParams.delete(key);
    window.history.replaceState(null, "", url.href);
  }, [link.view]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); } catch (cause) {
      if (cause instanceof RequestError && cause.code === "EMAIL_NOT_VERIFIED") {
        setAwaitingVerification(true);
        setNotice(verificationNotice);
      } else setError(errorText(cause));
    } finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = fieldValue(data, "password");
    const email = preview?.email ?? fieldValue(data, "email");
    void run(async () => {
      if (recovering) {
        await request("/api/auth/request-password-reset", { email: email.trim().toLowerCase(), redirectTo: `${window.location.origin}/?account=reset` });
        setNotice("Si existe una cuenta para ese correo, recibirás un enlace para recuperar el acceso.");
        return;
      }
      if (resetting) {
        if (!link.resetToken || password !== fieldValue(data, "confirm-password")) throw new Error("Comprueba que las contraseñas sean iguales.");
        await request("/api/auth/reset-password", { token: link.resetToken, newPassword: password });
        setNotice("Contraseña actualizada. Las sesiones anteriores se cerraron.");
        setMode("login");
        await done();
        return;
      }
      if (token && preview) {
        if (!user && preview.existing) await signIn(email, password);
        const accepted = await product<{ companyId: string }>("/invitation/accept", {
          token, ...(newInvite ? { name: fieldValue(data, "name"), password } : {}),
        });
        if (newInvite) {
          try { await signIn(email, password); }
          catch (cause) {
            if (!(cause instanceof RequestError && cause.code === "EMAIL_NOT_VERIFIED")) throw cause;
            clear(true);
            await done();
            return;
          }
        }
        clear();
        await done(accepted.companyId);
        return;
      }
      if (registering) {
        await product("/register", { name: fieldValue(data, "name"), company: fieldValue(data, "company"), email, password });
        setMode("login");
      }
      await signIn(email.trim().toLowerCase(), password);
      await done();
    });
  }

  const demo = () => run(async () => {
    const id = crypto.randomUUID();
    const email = `demo-${id}@example.test`;
    const password = crypto.randomUUID();
    await product("/demo", { name: "Administrador demo", company: "Mi empresa demo", email, password });
    await signIn(email, password);
    await done();
  });

  return <main className="auth-wrap">
    <section className="intro">
      <Brand />
      <div className="intro-copy"><p className="eyebrow">Portal de empresas</p>
        <h1>Tu equipo, en su propio espacio.</h1>
        <p>Gestiona el acceso de tus colaboradores y la suscripción mensual de tu empresa desde un solo lugar.</p>
      </div>
      <div className="intro-note"><span aria-hidden="true">●</span> Acceso y roles independientes por empresa</div>
    </section>
    <section className="panel auth-panel">
      <p className="eyebrow">{token ? "Invitación" : registering ? "Nuevo espacio" : "Acceso al portal"}</p>
      <h2>{token ? preview ? `Únete a ${preview.company}` : "Invitación al equipo" : registering ? "Registra tu empresa"
        : recovering ? "Recupera tu acceso" : resetting ? "Cambia tu contraseña" : "Inicia sesión"}</h2>
      {token && invite.isPending && <p role="status">Comprobando invitación…</p>}
      <Feedback message={error || (invite.isError ? errorText(invite.error) : "")} />
      {!token && link.view === "verified" && link.failed && <Feedback message="El enlace de verificación venció o no es válido. Inicia sesión para recibir otro." />}
      {resetting && !link.resetToken && <Feedback message="El enlace no es válido o ya venció. Solicita uno nuevo." />}
      {notice && <p role="status" className="plan-note">{notice}</p>}
      {import.meta.env.DEV && (awaitingVerification || recovering || !!token) && <a className="underlink" href="http://127.0.0.1:8025" target="_blank" rel="noreferrer">Abrir bandeja local de pruebas</a>}
      {preview && <p className="muted">Invitación para <strong>{preview.email}</strong> · {labels[preview.role]}</p>}
      {(!token || preview) && (!resetting || link.resetToken) && <form className="stack" onSubmit={submit}>
        {(registering || newInvite) && <Field name="name" label="Nombre" autoComplete="name" minLength={2} maxLength={100} />}
        {registering && <Field name="company" label="Nombre de la empresa" autoComplete="organization" minLength={2} maxLength={100} />}
        {!token && !resetting && <Field name="email" label="Correo electrónico" type="email" autoComplete="email" />}
        {(!user || resetting) && !recovering && <Field name="password" label={registering || newInvite || resetting ? "Contraseña (mín. 12 caracteres)" : "Contraseña"}
          type="password" autoComplete={registering || newInvite || resetting ? "new-password" : "current-password"}
          minLength={registering || newInvite || resetting ? 12 : undefined} maxLength={128} />}
        {resetting && <Field name="confirm-password" label="Confirma la contraseña" type="password" autoComplete="new-password" minLength={12} maxLength={128} />}
        <Button disabled={busy || (!!user && !!preview && user.email !== preview.email)} type="submit">
          {busy ? "Procesando…" : token ? "Aceptar invitación" : registering ? "Crear empresa"
            : recovering ? "Enviar enlace" : resetting ? "Guardar contraseña" : "Entrar"}
        </Button>
      </form>}
      {token && user && preview && user.email !== preview.email && <p className="muted">Tu sesión actual no corresponde al correo invitado.</p>}
      {token && user && <Button variant="outline" disabled={busy} onClick={() => void run(async () => { await signOut(); await done(); })}>Cerrar sesión actual</Button>}
      {token ? <Button variant="link" disabled={busy} onClick={() => clear()}>Volver al portal</Button> : <>
        <Button variant="link" type="button" disabled={busy} onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }}>
          {mode === "login" ? "Registrar mi empresa" : "Volver a iniciar sesión"}
        </Button>
        {(mode === "login" || resetting) && <Button variant="link" type="button" disabled={busy} onClick={() => { setMode("recover"); setError(""); setNotice(""); }}>Olvidé mi contraseña</Button>}
        {mode === "login" && import.meta.env.DEV && demoAvailable && <div className="demo-entry">
          <Button variant="outline" type="button" disabled={busy} onClick={() => void demo()}>Explorar una empresa demo</Button>
          <p className="small muted">Crea un espacio de prueba sin introducir datos. Si cierras sesión, no podrás volver a entrar con esta cuenta demo.</p>
        </div>}
      </>}
    </section>
  </main>;
}

type Task = {
  id: string; title: string; detail: string; state: "todo" | "doing" | "done";
  priority: "low" | "normal" | "high"; assigneeId: string | null; dueDate: string | null; archivedAt: string | null;
};
const priorities = { low: "Baja", normal: "Normal", high: "Alta" } as const;
const taskColumns = [
  { id: "todo", label: "Por hacer" }, { id: "doing", label: "En curso" }, { id: "done", label: "Completada" },
] as const;

function TaskFields({ task, members }: { task?: Task; members: Company["members"] }) {
  const key = task?.id ?? "new";
  return <>
    <Field name={`${key}-title`} label="Título" minLength={2} maxLength={100} defaultValue={task?.title} />
    <Field name={`${key}-detail`} label="Descripción" maxLength={600} required={false} defaultValue={task?.detail} />
    <Field name={`${key}-date`} label="Fecha límite" type="date" min="1900-01-01" max="9999-12-31" required={false} defaultValue={task?.dueDate ?? ""} />
    <div className="field"><Label htmlFor={`${key}-priority`}>Prioridad</Label>
      <NativeSelect id={`${key}-priority`} name={`${key}-priority`} defaultValue={task?.priority ?? "normal"}>
        {Object.entries(priorities).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
      </NativeSelect></div>
    <div className="field"><Label htmlFor={`${key}-assignee`}>Responsable</Label>
      <NativeSelect id={`${key}-assignee`} name={`${key}-assignee`} defaultValue={task?.assigneeId ?? ""}>
        <NativeSelectOption value="">Sin asignar</NativeSelectOption>
        {members.map((member) => <NativeSelectOption key={member.id} value={member.id}>{member.name}</NativeSelectOption>)}
      </NativeSelect></div>
  </>;
}
const taskData = (form: HTMLFormElement, key = "new") => {
  const data = new FormData(form);
  return { title: fieldValue(data, `${key}-title`), detail: fieldValue(data, `${key}-detail`),
    dueDate: fieldValue(data, `${key}-date`) || null, priority: fieldValue(data, `${key}-priority`),
    assigneeId: fieldValue(data, `${key}-assignee`) || null };
};
const localDate = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString("es-MX");

function Tasks({ company, endpoint }: { company: Company; endpoint: string }) {
  const cache = useQueryClient();
  const key = ["company", company.id, "tasks"];
  const [filters, setFilters] = useState("");
  const [page, setPage] = useState(1);
  const [archived, setArchived] = useState(false);
  const [editId, setEditId] = useState("");
  const query = useQuery({
    queryKey: [...key, filters, page, archived],
    queryFn: () => product<{ tasks: Task[]; hasMore: boolean }>(`${endpoint}/tasks?${filters}&page=${page}&archived=${archived ? 1 : 0}`),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writable = company.permissions.tasksWritable;
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await action(); await cache.invalidateQueries({ queryKey: key }); }
    catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  return <section className="panel tasks-panel" aria-labelledby="tasks-heading">
    <div className="section-title"><div><p className="eyebrow">03 · Operación</p><h2 id="tasks-heading">Tablero de tareas</h2></div>
      {!writable && <Tag>Solo lectura</Tag>}</div>
    <p className="muted">{writable ? "Añade trabajo pendiente y comparte el avance con tu equipo."
      : "Activa el plan mensual para cambiar tareas. Tus tareas existentes siguen visibles."}</p>
    {writable && !archived && <form className="task-form" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      void run(async () => {
        await product(`${endpoint}/tasks`, taskData(form));
        form.reset();
        setPage(1);
      });
    }}>
      <TaskFields members={company.members} />
      <Button type="submit" disabled={busy}>Crear tarea</Button>
    </form>}
    <form className="task-form filters" onSubmit={(event) => {
      event.preventDefault();
      const params = new URLSearchParams();
      for (const [field, value] of new FormData(event.currentTarget)) if (String(value).trim()) params.set(field, String(value).trim());
      setFilters(params.toString()); setPage(1); setEditId("");
    }}>
      <Field name="q" label="Buscar tareas" type="search" maxLength={100} required={false} />
      <div className="field"><Label htmlFor="filter-priority">Filtrar por prioridad</Label>
        <NativeSelect id="filter-priority" name="priority"><NativeSelectOption value="">Todas</NativeSelectOption>
          {Object.entries(priorities).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}</NativeSelect></div>
      <div className="field"><Label htmlFor="filter-assignee">Filtrar por responsable</Label>
        <NativeSelect id="filter-assignee" name="assignee"><NativeSelectOption value="">Todos</NativeSelectOption>
          <NativeSelectOption value="none">Sin asignar</NativeSelectOption>
          {company.members.map((member) => <NativeSelectOption key={member.id} value={member.id}>{member.name}</NativeSelectOption>)}</NativeSelect></div>
      <div className="field"><Label htmlFor="filter-state">Filtrar por estado</Label>
        <NativeSelect id="filter-state" name="state"><NativeSelectOption value="">Todos</NativeSelectOption>
          {taskColumns.map(({id, label}) => <NativeSelectOption key={id} value={id}>{label}</NativeSelectOption>)}</NativeSelect></div>
      <Button type="submit" variant="outline">Filtrar</Button>
      <Button type="reset" variant="outline" onClick={() => { setFilters(""); setPage(1); }}>Limpiar filtros</Button>
    </form>
    <div className="billing-actions">
      <Button size="sm" variant={!archived ? "default" : "outline"} aria-pressed={!archived} onClick={() => { setArchived(false); setPage(1); setEditId(""); }}>Tareas activas</Button>
      <Button size="sm" variant={archived ? "default" : "outline"} aria-pressed={archived} onClick={() => { setArchived(true); setPage(1); setEditId(""); }}>Archivadas</Button>
    </div>
    <Feedback message={error || (query.isError ? errorText(query.error) : "")} />
    {query.isPending ? <p role="status">Cargando tareas…</p> : !query.isError && <div className="task-board">
      {taskColumns.map((column) => {
        const tasks = query.data?.tasks.filter((task) => task.state === column.id) ?? [];
        return <section className="task-column" key={column.id}>
          <h3>{column.label} <Tag>{tasks.length}</Tag></h3>
          {tasks.length === 0 && <p className="small muted task-empty">Sin tareas</p>}
          <ul>{tasks.map((task) => <li key={task.id} className="task-card">
            <strong>{task.title}</strong>
            {task.detail && <p className="small muted">{task.detail}</p>}
            <div className="member-actions"><Tag>{priorities[task.priority]}</Tag>
              <span className="small muted">{company.members.find((member) => member.id === task.assigneeId)?.name ?? "Sin asignar"}</span></div>
            {task.dueDate && <p className="small muted">Vence: <time dateTime={task.dueDate}>{localDate(task.dueDate)}</time></p>}
            {writable && !archived && <div className="member-editor-actions">
              <NativeSelect aria-label={`Estado de ${task.title}`} value={task.state} disabled={busy}
                onChange={(event) => void run(() => product(`${endpoint}/tasks/${task.id}`, { action: "state", state: event.target.value }))}>
                {taskColumns.map(({ id, label }) => <NativeSelectOption key={id} value={id}>{label}</NativeSelectOption>)}
              </NativeSelect>
              <Button size="sm" variant="outline" aria-label={`Editar tarea ${task.title}`} aria-expanded={editId === task.id}
                disabled={busy} onClick={() => setEditId(editId === task.id ? "" : task.id)}>Editar</Button>
            </div>}
            {writable && !archived && editId === task.id && <form className="stack" onSubmit={(event) => {
              event.preventDefault();
              const input = taskData(event.currentTarget, task.id);
              void run(async () => { await product(`${endpoint}/tasks/${task.id}`, { action: "edit", ...input }); setEditId(""); });
            }}>
              <TaskFields members={company.members} task={task} />
              <Button size="sm" disabled={busy}>Guardar cambios</Button>
            </form>}
            {writable && company.role === "admin" && <Button size="sm" variant="outline" disabled={busy}
              aria-label={`${archived ? "Restaurar" : "Archivar"} tarea ${task.title}`}
              onClick={() => void run(() => product(`${endpoint}/tasks/${task.id}`, { action: archived ? "restore" : "archive" }))}>
              {archived ? "Restaurar" : "Archivar"}</Button>}
          </li>)}</ul>
        </section>;
      })}
    </div>}
    {(page > 1 || query.data?.hasMore) && <div className="billing-actions">
      <Button size="sm" variant="outline" disabled={page === 1 || query.isFetching} onClick={() => { setPage(page - 1); setEditId(""); }}>Anterior</Button>
      <span className="small muted">Página {page}</span>
      <Button size="sm" variant="outline" disabled={!query.data?.hasMore || query.isFetching} onClick={() => { setPage(page + 1); setEditId(""); }}>Siguiente</Button>
    </div>}
  </section>;
}

const historyLabels: Record<string, string> = {
  company_created: "Creó la empresa", company_renamed: "Renombró la empresa",
  invitation_created: "Generó una invitación", invitation_revoked: "Revocó una invitación",
  invitation_accepted: "Aceptó una invitación", role_changed: "Cambió un rol", member_removed: "Retiró un acceso",
};
function History({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["company", id, "history", page],
    queryFn: () => product<{ events: { id: string; actorName: string; action: string; target: string | null; role: Role | null; createdAt: string }[]; hasMore: boolean }>(`/companies/${id}/history?page=${page}`),
  });
  return <div className="stack">
    {query.isPending && <p role="status">Cargando historial…</p>}
    {query.isError && <Feedback message={errorText(query.error)} />}
    {query.data?.events.length === 0 && <p className="muted">Todavía no hay cambios registrados.</p>}
    <ul className="rows">{query.data?.events.map((event) => <li key={event.id}><div>
      <strong>{historyLabels[event.action] ?? event.action}</strong>
      <span>{event.actorName}{event.target ? ` · ${event.target}` : ""}{event.role ? ` · ${labels[event.role]}` : ""}</span>
    </div><time dateTime={event.createdAt} className="small muted">{new Date(event.createdAt).toLocaleString("es-MX")}</time></li>)}</ul>
    {(page > 1 || query.data?.hasMore) && <div className="billing-actions">
      <Button size="sm" variant="outline" disabled={page === 1 || query.isFetching} onClick={() => setPage(page - 1)}>Anterior</Button>
      <Button size="sm" variant="outline" disabled={!query.data?.hasMore || query.isFetching} onClick={() => setPage(page + 1)}>Siguiente</Button>
    </div>}
  </div>;
}

function StripeDetails({ endpoint, id, admin, status, returned }: { endpoint: string; id: string; admin: boolean; status: string; returned: boolean }) {
  const query = useQuery({
    queryKey: ["company", id, "billing", status],
    queryFn: () => product<{
      price: { currency: string; amount: number } | null; nextBilling: string | null;
      invoices: { id: string; number: string | null; status: string | null; total: number; currency: string; created: number; url: string | null }[];
    }>(`${endpoint}/billing`), staleTime: 30000,
    refetchInterval: returned ? 10000 : false,
  });
  const amount = (value: number, currency: string) => {
    const format = new Intl.NumberFormat("es-MX", { style: "currency", currency: currency.toUpperCase(), currencyDisplay: "code" });
    return format.format(value / (10 ** (format.resolvedOptions().maximumFractionDigits ?? 2)));
  };
  if (query.isPending) return <p className="small muted" role="status">Consultando datos de facturación…</p>;
  if (!query.data) return <div><Feedback message="No se pudieron consultar los datos de Stripe." /><Button size="sm" variant="outline" onClick={() => void query.refetch()}>Reintentar facturación</Button></div>;
  const { price, nextBilling, invoices } = query.data;
  const invoiceStates: Record<string, string> = { open: "Pendiente", paid: "Pagada", void: "Anulada", uncollectible: "Incobrable" };
  return <>
    {price && <p><strong>{amount(price.amount, price.currency)}</strong> al mes</p>}
    {nextBilling && <p className="small muted">Próximo cobro: <time dateTime={nextBilling}>{new Date(nextBilling).toLocaleDateString("es-MX")}</time></p>}
    {admin && <details className="pending"><summary>Facturas recientes</summary>
      {invoices.length === 0 ? <p className="small muted">Todavía no hay facturas.</p> : <ul className="rows">
        {invoices.map((item) => <li key={item.id}><div><strong>{item.number ?? "Factura de Stripe"}</strong>
          <span>{amount(item.total, item.currency)} · {invoiceStates[item.status ?? ""] ?? "Sin estado"} · {new Date(item.created * 1000).toLocaleDateString("es-MX")}</span></div>
          {item.url && <a className="underlink small" href={item.url} target="_blank" rel="noreferrer">Ver factura<span className="sr-only"> {item.number}</span></a>}</li>)}
      </ul>}
    </details>}
  </>;
}

function Workspace({ summary, userId, refresh }: { summary: CompanySummary; userId: string; refresh: (id?: string) => Promise<void> }) {
  const cache = useQueryClient();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState<{ id: string; role: Role; removing: boolean } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [returned, setReturned] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const flow = params.get("billing");
    return params.get("company") === summary.id && (flow === "checkout" || flow === "portal" || flow === "abandoned")
      ? { flow, until: Date.now() + 60000 } : null;
  });
  const queryKey = ["company", summary.id];
  const endpoint = `/companies/${summary.id}`;
  const query = useQuery({
    queryKey, queryFn: () => product<Company>(endpoint),
    refetchInterval: () => returned && returned.flow !== "abandoned" && Date.now() < returned.until ? 3000 : false,
  });
  const company = query.data;
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); await cache.invalidateQueries({ queryKey }); }
    catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      const result = await product<{ url: string }>(`${endpoint}/invitations`, { email: fieldValue(data, "invite-email"), role: fieldValue(data, "role") });
      setLink(result.url);
      setCopied(false);
      form.reset();
    });
  }
  const billing = (action: "activate" | "cancel" | "portal") => run(async () => {
    const result = await product<{ url?: string }>(`${endpoint}/billing`, { action });
    if (result.url) window.location.assign(result.url);
  });

  const manageMember = (id: string, action: { action: "role"; role: Role } | { action: "remove" }) => run(async () => {
    await product(`${endpoint}/members/${id}`, action);
    setEditing(null);
    if (id === userId) await refresh(action.action === "role" ? summary.id : undefined);
  });

  if (query.isPending) return <p role="status">Cargando empresa…</p>;
  if (!company || query.isError) return <Feedback message={errorText(query.error)} />;
  const admin = company.role === "admin";
  const manageTeam = admin && company.permissions.teamWritable;
  const adminCount = company.members.filter((member) => member.role === "admin").length;
  const demo = company.billing.mode === "demo";
  const billingAvailable = company.billing.mode !== "unavailable";
  const status = company.billing.status;
  const subscribed = ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"].includes(status);
  return <>
    <section className="welcome">
      <p className="eyebrow">Espacio de trabajo</p><h1>{company.name}</h1>
      <p>Consulta tu equipo y el estado de tu plan mensual.</p>
    </section>
    <Feedback message={error} />
    {admin && <details className="panel"><summary>Ajustes de empresa</summary>
      {manageTeam ? <form className="task-form" onSubmit={(event) => {
        event.preventDefault();
        const name = fieldValue(new FormData(event.currentTarget), "company-settings-name");
        void run(async () => { await product(`${endpoint}/settings`, { name }); await refresh(company.id); });
      }}>
        <Field key={company.name} name="company-settings-name" label="Nombre de la empresa" minLength={2} maxLength={100} defaultValue={company.name} />
        <Button disabled={busy}>Guardar nombre de empresa</Button>
      </form> : <p className="muted">El nombre no se puede cambiar mientras el equipo esté en solo lectura.</p>}
      <details className="pending" onToggle={(event) => setShowHistory(event.currentTarget.open)}>
        <summary>Historial de accesos</summary>{showHistory && <History id={company.id} />}
      </details>
    </details>}
    <div className="workspace-grid">
      <section className="panel">
        <div className="section-title"><div><p className="eyebrow">01 · Personas</p><h2>Equipo</h2></div><Tag>{company.members.length} {company.members.length === 1 ? "persona" : "personas"}</Tag></div>
        {manageTeam && adminCount === 1 && <p className="small muted team-note">Para cambiar el rol o retirar el acceso al único administrador, primero nombra a otro.</p>}
        {!company.permissions.teamWritable && <p className="small muted team-note">El equipo está en solo lectura. Los administradores aún pueden gestionar la facturación.</p>}
        <ul className="rows">
          {company.members.map((person) => {
            const edit = editing?.id === person.id ? editing : null;
            return <li className="member-row" key={person.id}>
              <div className="member-line">
                <div className="member-person"><strong>{person.name}{person.id === userId ? " (tú)" : ""}</strong><span>{person.email}</span></div>
                <div className="member-actions">
                  <Tag>{labels[person.role]}</Tag>
                  {manageTeam && (person.role !== "admin" || adminCount > 1) && <Button size="sm" variant="outline" disabled={busy}
                    aria-label={`Gestionar acceso de ${person.name}`} aria-expanded={!!edit}
                    onClick={() => setEditing(edit ? null : { id: person.id, role: person.role, removing: false })}>Gestionar</Button>}
                </div>
              </div>
              {manageTeam && edit && <div className="member-editor">
                {edit.removing ? <>
                  <p>¿Retirar el acceso de <strong>{person.name}</strong> a esta empresa? No se eliminará su cuenta.</p>
                  <div className="member-editor-actions">
                    <Button size="sm" variant="destructive" disabled={busy} onClick={() => void manageMember(person.id, { action: "remove" })}>Confirmar retirada</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing({ ...edit, removing: false })}>Cancelar</Button>
                  </div>
                </> : <form className="member-editor-actions" onSubmit={(event) => {
                  event.preventDefault();
                  void manageMember(person.id, { action: "role", role: edit.role });
                }}>
                  <div className="field"><Label htmlFor={`member-role-${person.id}`}>Nuevo rol</Label>
                    <NativeSelect id={`member-role-${person.id}`} value={edit.role} disabled={busy}
                      onChange={(event) => setEditing({ ...edit, role: event.target.value as Role })}>
                      <NativeSelectOption value="member">Miembro</NativeSelectOption>
                      <NativeSelectOption value="admin">Administrador</NativeSelectOption>
                    </NativeSelect></div>
                  <Button type="submit" size="sm" disabled={busy || edit.role === person.role}>Guardar rol</Button>
                  <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => setEditing({ ...edit, removing: true })}>Retirar acceso</Button>
                </form>}
              </div>}
            </li>;
          })}
        </ul>
        {manageTeam && <div className="invite-block">
          <h3>Invitar al equipo</h3>
          <p className="muted small">El enlace vence en siete días y solo se puede usar una vez.</p>
          <form className="invite-form" onSubmit={invite}>
            <Field name="invite-email" label="Correo del empleado" type="email" maxLength={254} placeholder="nombre@empresa.com" />
            <div className="field"><Label htmlFor="role">Rol</Label><NativeSelect name="role" id="role">
              <NativeSelectOption value="member">Miembro</NativeSelectOption>
              <NativeSelectOption value="admin">Administrador</NativeSelectOption>
            </NativeSelect></div>
            <Button disabled={busy} type="submit">Generar enlace</Button>
          </form>
          {link && <div className="invite-link">
            <Label htmlFor="share-invite">Comparte este enlace de forma privada</Label>
            <div><Input id="share-invite" value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
              <Button variant="outline" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true)).catch(() => setError("Selecciona y copia el enlace manualmente."))}>
                {copied ? "Copiado" : "Copiar"}
              </Button></div>
          </div>}
          {company.invitations.length > 0 && <details className="pending"><summary>Invitaciones sin aceptar ({company.invitations.length})</summary>
            <ul className="rows">{company.invitations.map((item) => <li key={item.id}>
              <div><strong>{item.email}</strong><span>{labels[item.role]} · Vence {new Date(item.expiresAt).toLocaleDateString("es")}</span></div>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => {
                await product(`${endpoint}/invitations/${item.id}/revoke`, {});
                setLink("");
              })}>Revocar</Button>
            </li>)}</ul></details>}
        </div>}
      </section>
      <section className="panel billing">
        <div className="section-title"><div><p className="eyebrow">02 · Facturación</p><h2>Plan mensual</h2></div><Tag good={status === "active"}>{billingLabels[status] ?? status}</Tag></div>
        {!demo && returned && <div className="plan-note">
          <p role="status">{returned.flow === "abandoned" ? "Saliste de Checkout sin confirmar la compra."
            : "Volviste de Stripe. El estado del plan solo cambia cuando Stripe lo confirma."}</p>
          <Button size="sm" variant="link" onClick={() => {
            const url = new URL(window.location.href);
            url.searchParams.delete("billing");
            url.searchParams.delete("company");
            window.history.replaceState(null, "", url.href);
            setReturned(null);
          }}>Cerrar aviso</Button>
        </div>}
        <div className="plan-note">
          <strong>{demo ? "Modo demo" : billingAvailable ? "Stripe en modo prueba" : "Facturación sin configurar"}</strong>
          <p>{demo ? "Puedes activar y cancelar el plan sin añadir una tarjeta. No se realiza ningún cobro."
            : billingAvailable ? "Gestiona el plan con tarjetas de prueba. El estado lo confirma Stripe." : "El servidor no tiene un proveedor de facturación disponible."}</p>
        </div>
        {company.billing.cancelScheduled && <p className="small muted" role="status">Cancelación programada. El plan sigue vigente hasta el final del periodo.</p>}
        {company.billing.mode === "stripe" && <StripeDetails endpoint={endpoint} id={company.id} admin={admin} status={status}
          returned={!!returned && returned.flow !== "abandoned" && Date.now() < returned.until} />}
        {["past_due", "unpaid", "incomplete"].includes(status) && <p className="small muted">El espacio está en solo lectura. Un administrador puede revisar la factura o actualizar el método de pago en Stripe.</p>}
        {admin && billingAvailable ? <div className="billing-actions">
          {!subscribed && <Button disabled={busy} onClick={() => void billing("activate")}>{demo ? "Activar plan demo" : "Abrir Checkout"}</Button>}
          {demo && subscribed && <Button variant="outline" disabled={busy} onClick={() => void billing("cancel")}>Cancelar plan demo</Button>}
          {company.billing.portalAvailable && <Button variant="outline" disabled={busy} onClick={() => void billing("portal")}>Gestionar en Stripe</Button>}
        </div> : !admin && billingAvailable && <p className="small muted">Solo un administrador puede cambiar el plan.</p>}
      </section>
    </div>
    <Tasks company={company} endpoint={endpoint} />
  </>;
}

function AccountSettings({ user, refresh, activeCompany }: { user: NonNullable<Me["user"]>; refresh: (id?: string) => Promise<void>; activeCompany?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  function submit(event: FormEvent<HTMLFormElement>, kind: "profile" | "password" | "company") {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true); setError(""); setNotice("");
    void (async () => {
      if (kind === "profile") {
        await product("/profile", { name: fieldValue(data, "profile-name") });
        await refresh(activeCompany);
        setNotice("Perfil actualizado.");
      } else if (kind === "company") {
        const { id } = await product<{ id: string }>("/companies", { name: fieldValue(data, "new-company") });
        await refresh(id); form.reset(); setNotice("Empresa creada y seleccionada.");
      } else {
        const newPassword = fieldValue(data, "change-new");
        if (newPassword !== fieldValue(data, "change-confirm")) throw new Error("Las contraseñas no coinciden.");
        await request("/api/auth/change-password", { currentPassword: fieldValue(data, "change-current"), newPassword, revokeOtherSessions: true });
        form.reset(); setNotice("Contraseña cambiada. Se cerraron las demás sesiones.");
      }
    })().catch((cause) => setError(errorText(cause))).finally(() => setBusy(false));
  }
  return <details className="panel account-panel"><summary>Mi cuenta y empresas</summary>
    <Feedback message={error} />{notice && <p role="status" className="plan-note">{notice}</p>}
    <div className="settings-grid">
      <form className="stack" onSubmit={(event) => submit(event, "profile")}><h3>Perfil</h3>
        <Field key={user.name} name="profile-name" label="Nombre de perfil" autoComplete="name" minLength={2} maxLength={100} defaultValue={user.name} />
        <p className="small muted">{user.email} · verificado</p><Button disabled={busy}>Guardar perfil</Button>
      </form>
      <form className="stack" onSubmit={(event) => submit(event, "password")}><h3>Seguridad</h3>
        <Field name="change-current" label="Contraseña actual" type="password" autoComplete="current-password" maxLength={128} />
        <Field name="change-new" label="Nueva contraseña" type="password" autoComplete="new-password" minLength={12} maxLength={128} />
        <Field name="change-confirm" label="Confirma la nueva contraseña" type="password" autoComplete="new-password" minLength={12} maxLength={128} />
        <Button disabled={busy}>Cambiar contraseña</Button>
      </form>
      <form className="stack" onSubmit={(event) => submit(event, "company")}><h3>Otra empresa</h3>
        <Field name="new-company" label="Nombre de la nueva empresa" minLength={2} maxLength={100} />
        <p className="small muted">Serás administrador de un espacio independiente.</p><Button disabled={busy}>Crear otra empresa</Button>
      </form>
    </div>
  </details>;
}

function App() {
  const cache = useQueryClient();
  const [token, setToken] = useState(inviteFromUrl);
  const [forceReset, setForceReset] = useState(() => new URLSearchParams(window.location.search).get("account") === "reset");
  const [selected, setSelected] = useState(() => new URLSearchParams(window.location.search).get("company") ?? "");
  const [error, setError] = useState("");
  const me = useQuery({ queryKey: ["me"], queryFn: () => product<Me>("/me") });
  useEffect(() => {
    const update = () => setToken(inviteFromUrl());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  async function refresh(id?: string) {
    setForceReset(false);
    setSelected(id ?? "");
    setError("");
    cache.removeQueries({ queryKey: ["company"] });
    await me.refetch();
  }
  function clearInvite(verification = false) {
    const url = new URL(window.location.href);
    url.hash = "";
    if (verification) url.searchParams.set("account", "awaiting");
    window.history.replaceState(null, "", url.href);
    setToken("");
    cache.removeQueries({ queryKey: ["invite"] });
  }
  if (me.isPending) return <p className="loading" role="status">Cargando TenantDesk…</p>;
  if (me.isError) return <main className="loading"><Feedback message={errorText(me.error)} /><Button onClick={() => void me.refetch()}>Reintentar</Button></main>;
  const { user, companies, demoAvailable } = me.data;
  if (!user || token || forceReset) return <AuthScreen key={token} token={token} user={user} done={refresh} clear={clearInvite} demoAvailable={demoAvailable} />;
  const company = companies.find((item) => item.id === selected) ?? companies[0];
  return <>
    <header className="topbar"><div className="topbar-inner">
      <Brand />
      <div className="account-strip">
        {company && <NativeSelect aria-label="Empresa activa" value={company.id} onChange={(event) => setSelected(event.target.value)}>
          {companies.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}
        </NativeSelect>}
        <span className="account-name">{user.name}</span>
        <Button variant="outline" size="sm" onClick={() => void signOut().then(() => refresh()).catch((cause) => setError(errorText(cause)))}>Cerrar sesión</Button>
      </div>
    </div></header>
    <main className="dashboard">
      <Feedback message={error} />
      <AccountSettings user={user} refresh={refresh} activeCompany={company?.id} />
      {company ? <Workspace key={company.id} summary={company} userId={user.id} refresh={refresh} /> : <section className="panel"><h1>Sin empresas asignadas</h1><p>Abre un enlace de invitación para unirte a un equipo.</p></section>}
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode><QueryClientProvider client={queryClient}><App /></QueryClientProvider></StrictMode>,
);
