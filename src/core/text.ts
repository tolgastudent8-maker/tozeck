// Sentences shared by the command line and the web page.
import { formatXlm } from './amount.ts';
import { type EnvelopeState, phase } from './chain.ts';

export const formatTime = (unix: number): string =>
  `${new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.ceil(seconds))} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days ${hours % 24} h`;
}

export function describeState(state: EnvelopeState, deadline: number): string {
  const left = formatDuration(deadline - state.now);
  const expired = state.now >= deadline;
  switch (phase(state, deadline)) {
    case 'claimable':
      return `It holds ${formatXlm(state.balance)}. It can be claimed for another ${left}, until ${formatTime(deadline)}.`;
    case 'refundable':
      return `The deadline has passed, so it can no longer be claimed. It holds ${formatXlm(state.balance)}, which can only go back to the refund address.`;
    case 'opened':
      return 'It is empty: the money was already claimed or refunded.';
    case 'empty':
      return `It is empty: no money has arrived${expired ? ', and the deadline has passed' : ' yet'}.`;
  }
}

export const EXCHANGE_WARNING =
  'Use an account you control. Do NOT use a deposit address of an exchange: the payment has no memo, so the exchange may not be able to credit it.';
