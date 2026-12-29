<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import { resolve } from '$app/paths';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import PatternFields from '#lib/components/PatternFields.svelte';
  import TimesHere from '#lib/components/TimesHere.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { enhance } from '#lib/enhance.js';
  import { useHomePattern } from '#lib/hooks/use-home-pattern.svelte.js';
  import { sectionLink } from '#lib/sections.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PatternField } from '@householdr/application';
  import type { PageProps } from './$types';

  let { data, form, params }: PageProps = $props();
  const editor = useHomePattern(() => form);

  const title = $derived(
    data.self ? m['pattern.title-you']() : m['pattern.title']({ name: data.name }),
  );
  /** Who sees it: heads that of a child, and never that of another adult (ADR-0018 §3–§4). */
  const seen = $derived.by(() => {
    if (!data.self) return m['pattern.seen']({ name: data.name });
    return data.child ? m['pattern.seen-child']() : m['pattern.seen-you']();
  });
  /** What the form shows: what was sent when it wasn't set, the member's pattern otherwise. */
  const values = $derived(form?.values ?? data.values);

  /** Why the server refused a field, in words, next to it (CODE-13). */
  const words: Record<PatternField, { id: string; problem: () => string }> = {
    kind: { id: 'kind-days', problem: m['pattern.invalid-kind'] },
    days: { id: 'days', problem: m['pattern.invalid-days'] },
    fromDay: { id: 'fromDay', problem: m['pattern.invalid-day'] },
    start: { id: 'start', problem: m['pattern.invalid-start'] },
    from: { id: 'from', problem: m['pattern.invalid-time'] },
    toDay: { id: 'toDay', problem: m['pattern.invalid-day'] },
    to: { id: 'to', problem: m['pattern.invalid-to'] },
  };
  const invalid = $derived(form?.invalid ?? []);
  const problems = $derived(
    Object.fromEntries(invalid.map((field) => [field, words[field].problem()])),
  );
  const status = $derived.by(() => {
    if (form?.done === 'set') return m['pattern.set-done']();
    if (form?.done === 'removed') return m['pattern.removed']();
    return '';
  });
</script>

<svelte:head>
  <title>{m['pattern.page-title']({ title })}</title>
</svelte:head>

<main class="page">
  <PageHeader
    {title}
    trail={[
      sectionLink('household', params.household),
      {
        href: resolve('/households/[household]/availability', params),
        text: data.alone ? m['availability.title-alone']() : m['availability.title'](),
      },
    ]}
    intro={m['pattern.intro']()}
    {status}
  />

  <!-- A new summary for every attempt, so it takes the focus again. -->
  {#key form}
    {#if form?.conflict}
      <ErrorSummary heading={m['pattern.failed']()} message={m['pattern.conflict']()} />
    {:else if invalid.length > 0}
      <ErrorSummary
        heading={m['pattern.failed']()}
        message={m['availability.check']()}
        fields={invalid.map((field) => ({ id: words[field].id, problem: words[field].problem() }))}
      />
    {/if}
  {/key}

  <Card as="section" aria-labelledby="now">
    <h2 id="now" class="text-lg font-semibold">{m['pattern.now']()}</h2>
    {#if data.current}
      <TimesHere pattern={data.current.pattern} next={data.current.next} locale={data.locale} />
      <form method="POST" action="?/remove" use:enhance={editor.send}>
        <input type="hidden" name="loaded" value={data.current.id} />
        <Button type="submit" variant="outline">{m['pattern.remove']()}</Button>
      </form>
    {:else}
      <p>{m['pattern.always']()}</p>
    {/if}
    <p class="text-sm text-muted-foreground">{seen}</p>
  </Card>

  <Card>
    <!-- The server checks the fields: the browser would also check those that don't show. -->
    <form
      method="POST"
      action="?/set"
      novalidate
      use:enhance={editor.send}
      oninput={editor.change}
      class="flex flex-col gap-4"
    >
      <input type="hidden" name="loaded" value={data.current?.id ?? ''} />
      <!-- Made again once the pattern is another, not after a preview, which would lose the focus. -->
      {#key data.current?.id}
        <PatternFields {values} {problems} starts={data.starts} locale={data.locale} />
      {/key}
      <!-- Sends the form without setting anything. -->
      <Button type="submit" formaction="?/preview" variant="outline">
        {m['pattern.preview']()}
      </Button>
      <div id="preview" role="status" class="empty:hidden">
        {#if form?.preview && editor.current}
          <!-- Without JavaScript the page loads again, and starts here (UI-7). An address with
             #preview would keep the focus from the summary when the preview is refused. -->
          <!-- svelte-ignore a11y_autofocus -->
          <div tabindex="-1" autofocus class="flex flex-col gap-2">
            <TimesHere
              pattern={form.preview.pattern}
              next={form.preview.next}
              locale={data.locale}
            />
          </div>
        {/if}
      </div>
      <Button type="submit" class="wide-on-phone">{m['pattern.set']()}</Button>
    </form>
  </Card>
</main>
