/** Whether this device prints a ticket when a dish the kitchen has is cancelled (on until switched off) */
const KEY = 'pos_print_cancel_ticket';

export const getCancelTicketChoice = () => {
  try {
    return localStorage.getItem(KEY) !== 'no';
  } catch (error) {
    return true;
  }
};

export const saveCancelTicketChoice = (on) => {
  try {
    localStorage.setItem(KEY, on ? 'yes' : 'no');
  } catch (error) {
    // Private mode: asked again next time
  }
};
