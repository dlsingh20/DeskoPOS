/** Guest name, phone and address of takeaway and delivery orders */
export const PHONE = /^\+?[\d\s-]{7,15}$/;

export const guestFrom = (order) => ({
  name: order?.customer_name || '',
  phone: order?.customer_phone || '',
  address: order?.delivery_address || '',
});

/** Messages per field; a delivery needs a phone number and an address */
export const guestErrors = ({ phone, address }, isDelivery) => {
  const errors = {};
  if (isDelivery && !phone.trim()) errors.phone = 'Enter the phone number.';
  else if (phone.trim() && !PHONE.test(phone.trim())) errors.phone = 'Enter a valid phone number.';
  if (isDelivery && !address.trim()) errors.address = 'Enter the delivery address.';
  return errors;
};

/** The fields as the server takes them */
export const toGuestBody = ({ name, phone, address }, isDelivery) => ({
  customer_name: name.trim(),
  customer_phone: phone.trim(),
  ...(isDelivery ? { delivery_address: address.trim() } : {}),
});
