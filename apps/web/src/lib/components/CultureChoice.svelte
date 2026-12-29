<script lang="ts">
  import Card from '#lib/components/Card.svelte';
  import ErrorSummary from '#lib/components/ErrorSummary.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
  import { useCultureChoice, type Culture } from '#lib/hooks/use-culture-choice.svelte.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** The account's language and country now; no language when the app doesn't have it. */
    culture: Culture;
    /** The version the choice is made from (ADR-0019 §5). */
    version: number;
    /** Whether the page came anew after saving one. */
    saved: boolean;
    /** What wasn't saved, and, when another device changed it first, what it is now. */
    refused:
      | { language: string | undefined; country: string | undefined; now: Culture | null }
      | undefined;
    /** The locale names are written in: the page's language, the account's conventions. */
    locale: string;
  }
  // The language and the country someone reads the app in, on their account page (ADR-0016 §2).
  let { culture, version, saved, refused, locale }: Props = $props();
  const choice = useCultureChoice(() => locale);
  const shown = $derived({
    language: refused?.language ?? culture.language ?? 'en',
    country: refused?.country ?? culture.country,
  });
</script>

<Card as="section" aria-labelledby="culture-title">
  <h2 id="culture-title" class="text-lg font-semibold">{m['language.title']()}</h2>
  {#if refused}
    <ErrorSummary
      heading={m['account.language-failed']()}
      message={refused.now ? m['account.language-conflict']() : m['account.language-invalid']()}
    />
    {#if refused.now}
      <!-- What it is now, to compare with what is still in the form (ADR-0019 §5). -->
      <p class="rounded-lg bg-muted p-4 wrap-break-word">{choice.said(refused.now)}</p>
    {/if}
  {/if}
  <p role="status" class="empty:hidden">{saved ? m['account.language-saved']() : ''}</p>
  <!-- Sent as a whole page, which comes back in the language chosen. -->
  <form method="POST" action="?/culture" class="flex flex-col gap-4">
    <input type="hidden" name="version" value={version} />
    <div class="flex flex-col gap-2">
      <Label for="language">{m['household-setup.your-language']()}</Label>
      <NativeSelect
        id="language"
        name="language"
        class="w-full"
        required
        value={shown.language}
        aria-describedby="language-cookie"
      >
        {#each choice.languages as language (language.code)}
          <NativeSelectOption value={language.code} lang={language.code}>
            {language.name}
          </NativeSelectOption>
        {/each}
      </NativeSelect>
      <!-- This browser keeps it for after signing out (ADR-0012 §1). -->
      <p id="language-cookie" class="text-sm text-muted-foreground">{m['language.cookie']()}</p>
    </div>
    <div class="flex flex-col gap-2">
      <Label for="country">{m['household-setup.country']()}</Label>
      <NativeSelect
        id="country"
        name="country"
        class="w-full"
        required
        value={shown.country}
        aria-describedby="country-hint"
      >
        {#each choice.countries as country (country.code)}
          <NativeSelectOption value={country.code}>{country.name}</NativeSelectOption>
        {/each}
      </NativeSelect>
      <p id="country-hint" class="text-sm text-muted-foreground">
        {m['account.country-hint']()}
      </p>
    </div>
    <Button type="submit">{m['account.save-language']()}</Button>
  </form>
</Card>
