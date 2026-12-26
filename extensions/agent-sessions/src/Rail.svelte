<!-- One core for each thing the user asked, beside the conversation. Click one to go there. -->
<script lang="ts">
  interface Props {
    prompts: { turn: number; text: string }[];
    /** Index in `prompts` of what is being read. */
    current: number;
    label: string;
    onchoose: (turn: number) => void;
  }
  const { prompts, current, label, onchoose }: Props = $props();
</script>

<nav aria-label={label}>
  <ol style:--count={prompts.length}>
    {#each prompts as { turn, text }, i (turn)}
      <li>
        <button type="button" aria-current={i === current} onclick={() => onchoose(turn)}>
          <span>{text}</span>
        </button>
      </li>
    {/each}
  </ol>
</nav>

<style>
  nav {
    position: sticky;
    z-index: 1;
    top: 45vh;
    height: 0;
  }
  /* Narrower than this, there is no room beside the text. */
  @container (max-width: 42rem) {
    nav {
      display: none;
    }
  }
  ol {
    position: absolute;
    right: -34px;
    display: flex;
    flex-direction: column;
    height: min(var(--count) * 13px, 62vh);
    transform: translateY(-50%);
  }
  li {
    flex: 1;
    min-height: 0;
  }
  button {
    position: relative;
    display: flex;
    width: 26px;
    height: 100%;
    align-items: center;
    justify-content: center;
  }
  button::before {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--line-strong);
    content: "";
    transition:
      transform var(--quick),
      background var(--quick);
  }
  button:hover::before,
  button[aria-current="true"]::before {
    background: var(--accent-fill);
    transform: scale(1.6);
  }
  span {
    position: absolute;
    right: 30px;
    display: none;
    width: max-content;
    max-width: 320px;
    padding: 6px 11px;
    overflow: hidden;
    border-radius: 8px;
    background: var(--raised);
    box-shadow: var(--shadow-2);
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button:is(:hover, :focus-visible) span {
    display: block;
  }
</style>
