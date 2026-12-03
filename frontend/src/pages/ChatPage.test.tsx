import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ChatView } from '../api.ts';
import { ChatPage } from './ChatPage.tsx';

vi.mock('../api.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api.ts')>();
  return { ...real, api: { ...real.api, chat: vi.fn(), sendChat: vi.fn() } };
});

const base: ChatView = {
  token: 'tok123tok123tok123ab',
  businessName: 'Bright Basket',
  subject: 'Delivery to Lagos',
  status: 'waiting_on_customer',
  customerName: 'Ada',
  messages: [
    { id: 1, author: 'customer', body: 'How long is delivery?', createdAt: '2026-12-03T10:00:00Z' },
    { id: 2, author: 'ai', body: 'Within Lagos in 1-2 working days.', createdAt: '2026-12-03T10:00:02Z' },
  ],
};

const renderChat = () =>
  render(
    <MemoryRouter initialEntries={[`/c/${base.token}`]}>
      <Routes>
        <Route path="/c/:token" element={<ChatPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.mocked(api.chat).mockReset().mockResolvedValue(base);
  vi.mocked(api.sendChat).mockReset();
});

describe('ChatPage', () => {
  it('shows the conversation with who said what', async () => {
    renderChat();
    expect(await screen.findByText('Within Lagos in 1-2 working days.')).toBeInTheDocument();
    expect(screen.getByText('Bright Basket')).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('Assistant')).toBeInTheDocument();
  });

  it('shows my message at once, then the reply', async () => {
    let finish: (v: ChatView) => void = () => {};
    vi.mocked(api.sendChat).mockReturnValue(new Promise((r) => (finish = r)));
    const user = userEvent.setup();
    renderChat();
    await screen.findByText('Within Lagos in 1-2 working days.');
    await user.type(screen.getByLabelText('Your message'), 'And to Abuja?{Enter}');
    expect(screen.getByText('And to Abuja?')).toBeInTheDocument();
    expect(screen.getByText('Typing…')).toBeInTheDocument();
    finish({ ...base, messages: [...base.messages, { id: 3, author: 'customer', body: 'And to Abuja?', createdAt: '' }, { id: 4, author: 'ai', body: 'Other states take 3-5 working days.', createdAt: '' }] });
    expect(await screen.findByText('Other states take 3-5 working days.')).toBeInTheDocument();
    expect(api.sendChat).toHaveBeenCalledWith(base.token, 'And to Abuja?');
  });

  it('keeps my text and shows the error when sending fails', async () => {
    vi.mocked(api.sendChat).mockRejectedValue(new ApiError(429, 'rate_limited', 'Too many messages. Please wait a moment and try again.'));
    const user = userEvent.setup();
    renderChat();
    await screen.findByText('Within Lagos in 1-2 working days.');
    await user.type(screen.getByLabelText('Your message'), 'Hello{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many messages');
    expect(screen.getByLabelText('Your message')).toHaveValue('Hello');
  });

  it('tells the customer when a person will reply', async () => {
    vi.mocked(api.chat).mockResolvedValue({ ...base, status: 'escalated' });
    renderChat();
    expect(await screen.findByText('A person will reply')).toBeInTheDocument();
  });
});
