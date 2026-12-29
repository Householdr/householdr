<script lang="ts">
  import { resolve } from '$app/paths';
  import { Button } from '#lib/components/ui/button/index.js';
  import { deviceName } from '#lib/device-name.js';
  import { enhance } from '#lib/enhance.js';
  import { useChildren } from '#lib/hooks/use-children.svelte.js';
  import { dayText, listOf } from '#lib/intl.js';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import type { PageProps } from './$types';

  let { data, form }: PageProps = $props();
  const children = useChildren(() => form?.done ?? data.changed ?? undefined);

  const signedIn = (days: number) =>
    days < 1 ? m['children.signed-in-today']() : m['children.signed-in-days']({ count: days });
  const added = (days: number) =>
    days < 1 ? m['security.added-today']() : m['security.added-days']({ count: days });
</script>

<svelte:head>
  <title>{m['children.page-title']()}</title>
</svelte:head>

{#snippet row(
  child: string,
  { id, name, detail }: { id: string; name: string; detail: string },
  { action, field, label }: { action: string; field: string; label: string },
)}
  <li class="flex flex-wrap items-center justify-between gap-3 p-4">
    <div id="{field}-{id}" class="min-w-0">
      <p class="font-medium wrap-anywhere">{name}</p>
      <p class="text-sm text-muted-foreground">{detail}</p>
    </div>
    <!-- Signing a device out is never held back without a connection, as on the security page. -->
    <form
      method="POST"
      {action}
      data-send-anyway={field === 'session' ? '' : undefined}
      use:enhance={children.about(child)}
    >
      <input type="hidden" name="child" value={child} />
      <input type="hidden" name={field} value={id} />
      <Button type="submit" variant="outline" aria-describedby="child-{child} {field}-{id}">
        {label}
      </Button>
    </form>
  </li>
{/snippet}

<main class="mx-auto flex w-full max-w-lg flex-col gap-6 px-4 py-12">
  <h1 class="text-2xl font-semibold">
    {m['children.title']()}
  </h1>
  <p role="status" class="empty:-mb-6">{children.statusOf() || children.statusOf('requests')}</p>

  {#each data.takingOver as { id, name, day, state } (id)}
    <div class="flex flex-col gap-4 rounded-lg border p-4 wrap-anywhere">
      <p id="taking-over-{id}">
        {state === 'checking'
          ? m['children.taking-over-checking']({ name })
          : m['children.taking-over']({ name, day: dayText(day, data.locale) })}
      </p>
      {#if state === 'approved'}
        <p>{m['children.taking-over-checked']({ name })}</p>
      {:else if state === 'open'}
        <!-- No veto: it has the operator check it with the child (ADR-0043 §3). -->
        <form
          method="POST"
          action="?/reportTakeOver"
          class="flex flex-col gap-2"
          use:enhance={children.about('requests')}
        >
          <input type="hidden" name="child" value={id} />
          <Button
            type="submit"
            variant="outline"
            aria-describedby="taking-over-{id} report-{id}"
            class="h-auto min-h-11 self-start whitespace-normal"
          >
            {m['children.report']()}
          </Button>
          <p id="report-{id}" class="text-sm text-muted-foreground">
            {m['children.report-hint']()}
          </p>
        </form>
      {/if}
    </div>
  {/each}

  {#if data.flags['children-accounts']}
    {#if data.requests.length > 0}
      <section aria-labelledby="requests" class="flex flex-col gap-4">
        <h2 id="requests" class="text-lg font-semibold">
          {m['guardian-requests.title']()}
        </h2>
        <p>{m['guardian-requests.how']()}</p>
        <ul class="flex flex-col divide-y rounded-lg border">
          {#each data.requests as request (request.id)}
            {@const where = children.where(request)}
            <li class="flex flex-col gap-3 p-4">
              <div id="request-{request.id}" class="flex flex-col gap-1 wrap-anywhere">
                <p class="font-medium">{children.asked(request, data.locale)}</p>
                {#if where}
                  <p>{where}</p>
                {/if}
                {#if request.kind === 'account.delete'}
                  <p>{m['guardian-requests.deletes']({ name: request.child })}</p>
                {:else if request.kind === 'account.birth-date'}
                  <p>{m['child-birth-date.intro']({ name: request.child })}</p>
                {:else if request.kind === 'profile.delete'}
                  <p>{m['guardian-requests.deletes-profile']({ name: request.child })}</p>
                {:else}
                  {#each children.corrections(request, data.locale) as correction (correction)}
                    <p>{correction}</p>
                  {/each}
                {/if}
                {#if request.takingOver}
                  <p>{m['children.not-while-taking-over']({ name: request.child })}</p>
                {/if}
                <p class="text-sm text-muted-foreground">
                  {#if request.own}
                    {m['guardian-requests.own']({ count: request.daysLeft })}
                  {:else if request.agreed}
                    {m['guardian-requests.agreed']({ count: request.daysLeft })}
                  {:else}
                    {m['guardian-requests.answer']({ count: request.daysLeft })}
                  {/if}
                </p>
              </div>
              <form
                method="POST"
                action={request.own ? '?/withdrawRequest' : '?/answerRequest'}
                use:enhance={children.about('requests')}
                class="flex flex-wrap gap-3"
              >
                <input type="hidden" name="request" value={request.id} />
                {#if request.own}
                  <Button type="submit" variant="outline" aria-describedby="request-{request.id}">
                    {m['guardian-requests.withdraw']()}
                  </Button>
                {:else}
                  {#if !request.agreed && !request.takingOver}
                    <Button
                      type="submit"
                      name="answer"
                      value="yes"
                      variant={request.kind === 'account.delete' ||
                      request.kind === 'profile.delete'
                        ? 'destructive'
                        : 'default'}
                      aria-describedby="request-{request.id}"
                    >
                      {m['guardian-requests.agree']()}
                    </Button>
                  {/if}
                  <Button
                    type="submit"
                    name="answer"
                    value="no"
                    variant="outline"
                    aria-describedby="request-{request.id}"
                  >
                    {m['guardian-requests.refuse']()}
                  </Button>
                {/if}
              </form>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if data.children.length > 0}
      <p>{m['children.intro']()}</p>
    {:else if data.guards && data.waitDays}
      <p>{m['recovery-wait.action']({ count: data.waitDays })}</p>
    {:else if data.guards}
      <p>
        {data.twoFactorOffered
          ? m['children.two-factors']()
          : m['children.two-factors-not-offered']()}
      </p>
      {#if data.twoFactorOffered}
        <a
          href={resolve('/security')}
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['security.title']()}
        </a>
      {/if}
      {#each data.canStop as child (child.id)}
        <a
          href={resolve('/children/[child]/step-down', { child: child.id })}
          class="flex min-h-11 items-center self-start wrap-anywhere underline underline-offset-4"
        >
          {m['stop-guarding.title']({ name: child.name })}
        </a>
      {/each}
    {:else if data.requests.length === 0}
      <p>{m['children.none']()}</p>
    {/if}

    {#each data.children as child (child.id)}
      <section aria-labelledby="child-{child.id}" class="flex flex-col gap-4">
        <h2 id="child-{child.id}" class="text-lg font-semibold wrap-anywhere">
          {child.name}
          <!-- In the heading, which names what is below it: it tells two children of one name apart. -->
          {#if child.households.length > 0}
            <span class="block text-sm font-normal text-muted-foreground">
              {listOf(child.households, getLocale())}
            </span>
          {/if}
        </h2>
        <p class="wrap-anywhere">
          {m['co-guardians.are']({
            names: listOf(
              child.guardians.map(({ name, me }) => (me ? m['co-guardians.me']({ name }) : name)),
              getLocale(),
            ),
          })}
        </p>
        <h3 id="devices-{child.id}" class="font-semibold">{m['security.devices']()}</h3>
        {#if child.devices.length > 0}
          <ul
            aria-labelledby="child-{child.id} devices-{child.id}"
            class="flex flex-col divide-y rounded-lg border"
          >
            {#each child.devices as device (device.id)}
              {@render row(
                child.id,
                { id: device.id, name: deviceName(device), detail: signedIn(device.days) },
                { action: '?/signOutDevice', field: 'session', label: m['security.sign-out']() },
              )}
            {/each}
          </ul>
        {:else}
          <p>{m['children.no-devices']()}</p>
        {/if}
        {#if child.passkeys.length > 0}
          <h3 id="passkeys-{child.id}" class="font-semibold">{m['security.passkeys']()}</h3>
          <p>{m['children.passkeys-intro']()}</p>
          <ul
            aria-labelledby="child-{child.id} passkeys-{child.id}"
            class="flex flex-col divide-y rounded-lg border"
          >
            {#each child.passkeys as passkey (passkey.id)}
              {@render row(
                child.id,
                { id: passkey.id, name: deviceName(passkey), detail: added(passkey.days) },
                {
                  ...{ action: '?/removePasskey', field: 'passkey' },
                  label: m['security.remove-passkey'](),
                },
              )}
            {/each}
          </ul>
        {/if}
        <p role="status" class="empty:-mb-4">{children.statusOf(child.id)}</p>
        <a
          href={resolve('/children/[child]/notifications', { child: child.id })}
          aria-describedby="child-{child.id}"
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['notification-settings.title']()}
        </a>
        <a
          href={resolve('/children/[child]/guardians', { child: child.id })}
          aria-describedby="child-{child.id}"
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['co-guardians.invite-title']()}
        </a>
        <a
          href={resolve('/children/[child]/birth-date', { child: child.id })}
          aria-describedby="child-{child.id}"
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['child-birth-date.link']()}
        </a>
        <a
          href={resolve('/children/[child]/delete', { child: child.id })}
          aria-describedby="child-{child.id}"
          class="flex min-h-11 items-center self-start underline underline-offset-4"
        >
          {m['children.delete-account']()}
        </a>
        {#if child.guardians.length > 1}
          <a
            href={resolve('/children/[child]/step-down', { child: child.id })}
            aria-describedby="child-{child.id}"
            class="flex min-h-11 items-center self-start underline underline-offset-4"
          >
            {m['stop-guarding.submit']()}
          </a>
        {/if}
      </section>
    {/each}

    <a
      href={resolve('/approve-device')}
      class="flex min-h-11 items-center self-start underline underline-offset-4"
    >
      {m['security.approve-device']()}
    </a>
  {/if}
</main>
