<script lang="ts">
  import { resolve } from '$app/paths';
  import Avatar from '#lib/components/Avatar.svelte';
  import DropDown from '#lib/components/DropDown.svelte';
  import DropDownLinks from '#lib/components/DropDownLinks.svelte';
  import Icon from '#lib/components/Icon.svelte';
  import LanguageChoice from '#lib/components/LanguageChoice.svelte';
  import Logo from '#lib/components/Logo.svelte';
  import SignOut from '#lib/components/SignOut.svelte';
  import caretDown from '#lib/icons/caret-down.js';
  import question from '#lib/icons/question.js';
  import shieldCheck from '#lib/icons/shield-check.js';
  import translate from '#lib/icons/translate.js';
  import userCircle from '#lib/icons/user-circle.js';
  import usersThree from '#lib/icons/users-three.js';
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
    /** The page's language, the ones the app offers, and where another is chosen signed out, if it can be there. */
    language: string;
    languages: readonly string[];
    languageAction: string | undefined;
    /** Whether the app offers more than one language, and an explanation of how it works. */
    offers: { languages: boolean; walkthrough: boolean };
  }
  /** The bar at the top of every page (ADR-0048 §2). */
  let {
    person,
    handedOver,
    mayChangeChild,
    childrenStay,
    language,
    languages,
    languageAction,
    offers,
  }: Props = $props();

  const links = $derived([
    ...(mayChangeChild
      ? [{ href: resolve('/change-child'), text: m['change-child.title'](), icon: usersThree }]
      : []),
    { href: resolve('/account'), text: m['account.title'](), icon: userCircle },
    { href: resolve('/security'), text: m['security.title'](), icon: shieldCheck },
    ...(offers.walkthrough
      ? [{ href: resolve('/how-it-works'), text: m['how-it-works.link'](), icon: question }]
      : []),
    ...(offers.languages
      ? [{ href: resolve('/account/language'), text: m['language.title'](), icon: translate }]
      : []),
  ]);
  const opens = 'flex min-h-11 min-w-11 items-center justify-center rounded-md';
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
      <div class="relative">
        <DropDown class={opens}>
          {#snippet opener()}
            <Avatar name={person.name} own />
            <span class="sr-only">{m['bar.menu']({ name: person.name })}</span>
          {/snippet}
          <p class="px-3 py-2 font-semibold">{person.name}</p>
          <nav aria-label={m['bar.links']()}>
            <DropDownLinks {links} />
          </nav>
          {#if person.signsOut}
            <div class="mt-2 border-t px-3 pt-3 pb-1">
              <SignOut {childrenStay} />
            </div>
          {/if}
        </DropDown>
      </div>
    {:else if languageAction}
      <!-- Another language loads the page anew, without what it shows only once. The page knows what it
           shows, also without JavaScript, so it is the page that hides this. -->
      <div class="relative in-[body:has([data-shown-once])]:hidden">
        <DropDown class={opens}>
          {#snippet opener()}
            <span class="sr-only">{m['language.title']()}:</span>
            <span class="flex items-center gap-1.5 px-1">
              {languageName(language)}
              <Icon path={caretDown} class="size-4" />
            </span>
          {/snippet}
          <LanguageChoice action={languageAction} {languages} current={language} />
        </DropDown>
      </div>
    {/if}
  </div>
</header>
