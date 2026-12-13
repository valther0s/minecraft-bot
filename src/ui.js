import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } from 'discord.js';

const RED = 0xed4245;
const GREEN = 0x57f287;
const GREY = 0x99aab5;
const BLUE = 0x5865f2;

// Confirmation buttons and paginated lists. Only the user who invoked the
// command may press its buttons. Unknown/expired actions are refused.
export function createUi() {
  const pending = new Map();
  const token = () => Math.random().toString(36).slice(2, 10);

  function embed(title, description, color = RED, fields = []) {
    const e = new EmbedBuilder().setTitle(title).setColor(color);
    // Discord rejects an empty description string; omit it when there is none.
    if (description) e.setDescription(description);
    if (fields.length) e.addFields(fields);
    e.setTimestamp();
    return e;
  }

  async function confirm(interaction, { title, body, danger = true, onConfirm }) {
    const t = token();
    pending.set(t, { userId: interaction.user.id, onConfirm, kind: 'confirm' });
    setTimeout(() => pending.delete(t), 60000).unref?.();
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ok:${t}`).setLabel('Confirm').setStyle(danger ? ButtonStyle.Danger : ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`no:${t}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    const view = { embeds: [embed(title, body, RED)], components: [row] };
    return interaction.deferred
      ? interaction.editReply(view)
      : interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
  }

  async function paginate(interaction, { title, pages, color = BLUE }) {
    const t = token();
    pending.set(t, { userId: interaction.user.id, kind: 'page', pages, title, page: 0 });
    setTimeout(() => pending.delete(t), 180000).unref?.();
    const view = pageView(t, 0, title, pages, color);
    return interaction.deferred
      ? interaction.editReply(view)
      : interaction.reply({ ...view, flags: MessageFlags.Ephemeral });
  }

  function pageView(t, page, title, pages, color) {
    const total = pages.length;
    const e = embed(title + (total > 1 ? ` (page ${page + 1}/${total})` : ''), pages[page], color);
    if (total <= 1) return { embeds: [e], components: [] };
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`pg:${t}:prev`).setLabel('Prev').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`pg:${t}:next`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(page >= total - 1),
    );
    return { embeds: [e], components: [row] };
  }

  async function handleButton(interaction) {
    const [kind, t, dir] = interaction.customId.split(':');
    const p = pending.get(t);
    if (!p) {
      await interaction.reply({ content: 'This action expired.', flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.user.id !== p.userId) {
      await interaction.reply({ content: 'This is not your action.', flags: MessageFlags.Ephemeral });
      return true;
    }

    if (p.kind === 'confirm') {
      pending.delete(t);
      if (kind === 'no') {
        await interaction.update({ embeds: [embed('Cancelled', 'No changes made.', GREY)], components: [] });
        return true;
      }
      await interaction.deferUpdate();
      try {
        const msg = await p.onConfirm();
        await interaction.editReply({ embeds: [embed('Done', msg, GREEN)], components: [] });
      } catch (e) {
        await interaction.editReply({ embeds: [embed('Error', e.message, RED)], components: [] });
      }
      return true;
    }

    if (p.kind === 'page') {
      p.page = dir === 'next' ? Math.min(p.page + 1, p.pages.length - 1) : Math.max(p.page - 1, 0);
      await interaction.update(pageView(t, p.page, p.title, p.pages, BLUE));
      return true;
    }
    return false;
  }

  return { confirm, paginate, handleButton, embed, colors: { RED, GREEN, GREY, BLUE } };
}
