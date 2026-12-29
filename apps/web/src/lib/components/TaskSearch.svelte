<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { m } from '#lib/paraglide/messages.js';
  import { foundId, searchId, searchLength } from '#lib/search.js';

  /**
   * The field that searches a list of tasks, inside the form that sends it without scripts, and how
   * many it `found`, which is read out.
   */
  let {
    search = $bindable(),
    found,
    action,
  }: {
    search: string;
    found: string;
    /** Where its button sends the form, when the form is for something else too. */
    action?: string | undefined;
  } = $props();
</script>

<search class="flex flex-col gap-2">
  <Label for={searchId}>{m['catalogue.search']()}</Label>
  <div class="flex flex-wrap gap-2">
    <Input
      id={searchId}
      name="search"
      type="search"
      autocomplete="off"
      enterkeyhint="search"
      maxlength={searchLength}
      bind:value={search}
      class="flex-[1_1_10rem]"
    />
    <Button
      type="submit"
      variant="outline"
      formaction={action}
      formnovalidate={action !== undefined}
    >
      {m['catalogue.search-submit']()}
    </Button>
  </div>
  <p id={foundId} role="status" tabindex="-1" class="scroll-mt-4 text-sm wrap-break-word">
    {found}
  </p>
</search>
