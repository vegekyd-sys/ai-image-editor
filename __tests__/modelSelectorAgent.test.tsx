import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ModelSelector from '@/components/ModelSelector';
import { LocaleProvider } from '@/lib/i18n';

describe('ModelSelector Agent tab', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        available: true,
        grokAvailable: true,
        planType: 'pro',
        weekly: {
          usedPercent: 61,
          remainingPercent: 39,
          windowDurationMins: 10_080,
          resetsAt: 1_788_465_960,
        },
        codex: {
          available: true,
          planType: 'pro',
          weekly: {
            usedPercent: 61,
            remainingPercent: 39,
            windowDurationMins: 10_080,
            resetsAt: 1_788_465_960,
          },
        },
        grok: {
          available: true,
          planType: 'SuperGrok Heavy',
          usage: {
            usedPercent: 24,
            remainingPercent: 76,
            windowDurationMins: 43_200,
            resetsAt: 1_788_465_960,
            periodType: 'monthly',
          },
        },
      }),
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows GPT-6 API and subscription choices while hiding GPT-5.6 in the UI', async () => {
    const onAgentModelChange = vi.fn();
    render(
      <LocaleProvider>
        <ModelSelector
          preferredModel="auto"
          onModelChange={vi.fn()}
          agentModel="auto"
          onAgentModelChange={onAgentModelChange}
        />
      </LocaleProvider>,
    );

    const trigger = screen.getByTestId('model-selector');
    expect(trigger.getAttribute('data-current-agent-model')).toBe('auto');
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '模型' });
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id);
    const imageTab = await screen.findByTestId('model-tab-image');
    await waitFor(() => expect(document.activeElement).toBe(imageTab));
    for (const tab of ['image', 'video', 'agent']) {
      const tabElement = screen.getByTestId(`model-tab-${tab}`);
      expect(document.getElementById(tabElement.getAttribute('aria-controls')!)).not.toBeNull();
    }

    const agentTab = await screen.findByTestId('model-tab-agent');
    fireEvent.click(agentTab);
    const agentPanel = await screen.findByRole('tabpanel');
    expect(agentTab.getAttribute('aria-controls')).toBe(agentPanel.id);
    expect(agentPanel.getAttribute('aria-labelledby')).toBe(agentTab.id);

    for (const id of ['gpt-6-luna', 'gpt-6.1-sol', 'grok-4.7', 'deepseek-v4-pro', 'deepseek-flash']) {
      expect(await screen.findByTestId(`agent-model-${id}`)).not.toBeNull();
    }
    expect(screen.queryByTestId('agent-model-grok-4.5')).toBeNull();
    for (const id of ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna']) {
      expect(screen.queryByTestId(`agent-model-${id}`)).toBeNull();
      expect(screen.queryByTestId(`agent-model-${id}-codex-subscription`)).toBeNull();
    }
    expect(await screen.findByTestId('agent-model-gpt-6-luna-codex-subscription')).not.toBeNull();
    expect(await screen.findByTestId('agent-model-gpt-6.1-sol-codex-subscription')).not.toBeNull();
    for (const id of ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra']) {
      expect(screen.getByTestId(`agent-model-${id}`).getAttribute('data-agent-provider')).toBe('openai');
      expect(screen.getByTestId(`agent-model-${id}-codex-subscription`).getAttribute('data-agent-provider'))
        .toBe('codex-subscription');
    }
    const grokPlan = await screen.findByTestId('agent-model-grok-4.7-grok-subscription');
    expect(grokPlan.textContent).toContain('Grok 4.7');
    expect(screen.getByTestId('agent-model-grok-4.7-grok-subscription').getAttribute('data-agent-provider'))
      .toBe('grok-subscription');
    expect(screen.getByTestId('agent-model-grok-4.7').getAttribute('data-agent-provider'))
      .toBe('openrouter');
    const providerGroups = Array.from(agentPanel.querySelectorAll('[data-agent-provider-group]'));
    expect(providerGroups.map(group => (
      group.getAttribute('data-agent-provider-group')
    ))).toEqual(['openai', 'codex', 'grok', 'other']);
    expect(providerGroups[0]?.textContent).toContain('OpenAI API');
    expect(agentPanel.textContent).not.toMatch(/Azure|OpenRouter/i);
    expect(providerGroups[1]?.textContent).toMatch(/Codex/);
    expect(providerGroups[2]?.textContent).toMatch(/Grok/);
    const codexUsage = screen.getByTestId('codex-subscription-usage');
    expect(codexUsage.textContent).toContain('39%');
    expect(codexUsage.classList.contains('mkr-agent-model-group-quota')).toBe(true);
    const codexHeader = codexUsage.closest('[data-agent-provider-group="codex"]');
    expect(codexHeader?.querySelector('.mkr-agent-model-group-reset')?.textContent).toMatch(/Resets|重置/);
    expect(codexHeader?.querySelector('.mkr-agent-model-group-title')?.textContent).toMatch(/Codex/);
    const grokUsage = screen.getByTestId('grok-subscription-usage');
    expect(grokUsage.textContent).toContain('76%');
    expect(grokUsage.closest('[data-agent-provider-group="grok"]')?.textContent).toMatch(/Grok/);
    expect(screen.queryByText(/Sonnet|Opus|Claude/i)).toBeNull();
    expect(screen.getByTestId('model-auto-agent').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('model-auto-agent'));
    expect(onAgentModelChange).toHaveBeenCalledWith('gpt-6-luna');

    fireEvent.click(screen.getByTestId('agent-model-gpt-6.1-sol'));
    expect(onAgentModelChange).toHaveBeenCalledWith('gpt-6.1-sol');

    expect(screen.queryByTestId('agent-model-gpt-6.2-astra')).toBeNull();
    expect(screen.queryByTestId('agent-model-gpt-6.2-astra-codex-subscription')).toBeNull();

    fireEvent.click(screen.getByTestId('agent-model-gpt-6.3-astra'));
    expect(onAgentModelChange).toHaveBeenLastCalledWith('gpt-6.3-astra');

    fireEvent.click(screen.getByTestId('agent-model-grok-4.7-grok-subscription'));
    expect(onAgentModelChange).toHaveBeenCalledWith('grok-4.7-grok-subscription');

    fireEvent.keyDown(agentTab, { key: 'ArrowLeft' });
    expect(screen.getByTestId('model-tab-video').getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '模型' })).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('positions the dialog in layout-viewport coordinates above a mobile keyboard', async () => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    vi.stubGlobal('visualViewport', {
      height: 500,
      offsetTop: 0,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const { unmount } = render(
      <LocaleProvider>
        <ModelSelector
          preferredModel="auto"
          onModelChange={vi.fn()}
          agentModel="auto"
          onAgentModelChange={vi.fn()}
        />
      </LocaleProvider>,
    );
    const trigger = screen.getByTestId('model-selector');
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 400,
      top: 400,
      right: 132,
      bottom: 432,
      left: 100,
      width: 32,
      height: 32,
      toJSON: () => ({}),
    });

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '模型' });
    expect(dialog.style.bottom).toBe('452px');
    expect(dialog.style.maxHeight).toBe('392px');

    unmount();
    vi.unstubAllGlobals();
  });

  it('keeps Image, Video, and Agent tabs the same height', async () => {
    vi.stubGlobal('innerWidth', 1024);
    vi.stubGlobal('innerHeight', 1000);

    const { unmount } = render(
      <LocaleProvider>
        <ModelSelector
          preferredModel="auto"
          onModelChange={vi.fn()}
          agentModel="auto"
          onAgentModelChange={vi.fn()}
        />
      </LocaleProvider>,
    );
    const trigger = screen.getByTestId('model-selector');
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 900,
      top: 900,
      right: 132,
      bottom: 932,
      left: 100,
      width: 32,
      height: 32,
      toJSON: () => ({}),
    });

    fireEvent.click(trigger);
    const imageTab = await screen.findByTestId('model-tab-image');
    const videoTab = screen.getByTestId('model-tab-video');
    const agentTab = screen.getByTestId('model-tab-agent');

    expect(imageTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').style.height).toBe('340px');

    fireEvent.click(videoTab);
    expect(screen.getByRole('tabpanel').style.height).toBe('340px');

    fireEvent.click(agentTab);
    expect(screen.getByRole('tabpanel').style.height).toBe('340px');

    unmount();
    vi.unstubAllGlobals();
  });
});
