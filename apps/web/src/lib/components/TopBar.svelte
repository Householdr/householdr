<script lang="ts">
  import { resolve } from '$app/paths';
  import BarMenu from '#lib/components/BarMenu.svelte';
  import LanguageChoice from '#lib/components/LanguageChoice.svelte';
  import Logo from '#lib/components/Logo.svelte';
  import SignOut from '#lib/components/SignOut.svelte';
  import { initialsOf } from '#lib/initials.js';
  import { languageName } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    /** Whoever is signed in, on a page about their account. */
    person: { name: string; signsOut: boolean } | null;
    /** Whether a child has a head's device in their hands, so that the bar leads nowhere. */
    handedOver: boolean;
    /** Whether a child is on a device that a guardian approved, where another can go on (ADR-0049 §8). */
    mayChangeChild: boolean;
    /** Whether children use this device too, whom signing out leaves on it (ADR-0010 §7). */
    childrenStay: boolean;
    /** The page's language, and where another is chosen signed out, if it can be there. */
    language: string;
    languageAction: string | undefined;
    /** Whether the app offers more than one language, and an explanation of how it works. */
    offers: { languages: boolean; walkthrough: boolean };
    locale: string;
  }
  /** The bar at the top of every page (ADR-0048 §2). */
  let {
    person,
    handedOver,
    mayChangeChild,
    childrenStay,
    language,
    languageAction,
    offers,
    locale,
  }: Props = $props();

  const links = $derived([
    ...(mayChangeChild
      ? [{ href: resolve('/change-child'), text: m['change-child.title']() }]
      : []),
    { href: resolve('/account'), text: m['account.title']() },
    { href: resolve('/security'), text: m['security.title']() },
    ...(offers.walkthrough
      ? [{ href: resolve('/how-it-works'), text: m['how-it-works.link']() }]
      : []),
    ...(offers.languages
      ? [{ href: resolve('/account#culture-title'), text: m['language.title']() }]
      : []),
  ]);
</script>

<!-- Above the page, which its open menu covers. -->
<header data-bar class="relative z-20 border-b bg-card text-card-foreground print:hidden">
  <div class="mx-auto flex max-w-[62rem] items-center justify-between gap-4 px-4 py-1.5">
    <svelte:element
      this={handedOver ? 'div' : 'a'}
      href={handedOver ? undefined : resolve('/')}
      class="flex min-h-11 min-w-0 items-center"
    >
      <Logo class="h-7 max-w-full" />
    </svelte:element>
    {#if person}
      <BarMenu>
        {#snippet opener()}
          <span
            aria-hidden="true"
            class="flex size-10 items-center justify-center rounded-full border border-transparent bg-primary text-sm font-semibold text-primary-foreground"
          >
            {initialsOf(person.name, locale)}
          </span>
          <span class="sr-only">{m['bar.menu']({ name: person.name })}</span>
        {/snippet}
        <p class="px-3 py-2 font-semibold">{person.name}</p>
        <nav aria-label={m['bar.links']()}>
          <ul>
            {#each links as { href, text } (href)}
              <li>
                <a
                  {href}
                  class="flex min-h-11 items-center rounded-md px-3 text-foreground hover:bg-muted"
                >
                  {text}
                </a>
              </li>
            {/each}
          </ul>
        </nav>
        {#if person.signsOut}
          <div class="mt-2 border-t px-3 pt-3 pb-1">
            <SignOut {childrenStay} />
          </div>
        {/if}
      </BarMenu>
    {:else if languageAction}
      <!-- Another language loads the page anew, without what it shows only once. The page knows what it
           shows, also without JavaScript, so it is the page that hides this. -->
      <div class="in-[body:has([data-shown-once])]:hidden">
        <BarMenu>
          {#snippet opener()}
            <span class="sr-only">{m['language.title']()}:</span>
            <span class="flex items-center gap-1.5 px-1">
              {languageName(language)}
              <svg
                aria-hidden="true"
                viewBox="0 0 12 8"
                class="w-3 fill-none stroke-current stroke-2"
              >
                <path d="M1 1.5 6 6.5 11 1.5" />
              </svg>
            </span>
          {/snippet}
          <LanguageChoice action={languageAction} current={language} />
        </BarMenu>
      </div>
    {/if}
  </div>
</header>
