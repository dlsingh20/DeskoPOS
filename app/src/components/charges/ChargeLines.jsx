import React, { useMemo, useState } from 'react';
import { Button, Flex, FormControl, FormErrorMessage, HStack, Input, Text, Tooltip, useToast } from '@chakra-ui/react';
import orderService from '../../services/OrderService';
import { IS_DESKOPOS } from '../../services/backend';
import printSettingsService from '../../services/PrintSettingsService';
import { useAccess } from '../../context/AccessContext';
import { usePOS } from '../../context/POSContext';
import { resolveRegionalFormat } from '../../utils/regionalFormat';
import { buildOrderTaxLines, taxLabel } from '../../utils/orderTaxes';
import { isDineInOrder, isDeliveryOrder } from '../../utils/fineDineUtils';
import { chargeError } from '../../utils/chargeInput';

const num = (value) => parseFloat(value) || 0;

const Line = ({ label, value, color, children }) => (
  <Flex justify="space-between" align="center" fontSize="sm" fontWeight="500" color={color} minH="22px" gap={3}>
    <HStack spacing={2} minW={0}>
      <Text>{label}</Text>
      {children}
    </HStack>
    <Text whiteSpace="nowrap">{value}</Text>
  </Flex>
);

/**
 * Everything between the discount and the total of an open bill: packing and delivery charge,
 * service charge (which can be taken off one bill), each tax with its rate, and rounding.
 *
 * @param {boolean} canEdit - the bill is open and nothing blocks changing it
 * @param {Function} onOrderUpdated - receives the fresh order after any change
 */
const ChargeLines = ({ order, formatPrice, canEdit, onOrderUpdated, mutedColor, isDisabled, disabledReason }) => {
  const toast = useToast();
  const { can } = useAccess();
  const { state } = usePOS();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null); // { field, value, error }
  const region = useMemo(() => resolveRegionalFormat(state.hotelSettings), [state.hotelSettings]);

  if (!order) return null;

  const editable = IS_DESKOPOS && canEdit && can('bill.settle');
  const taxes = buildOrderTaxLines(order, printSettingsService.get(order.restaurant, region.country).tax);
  const service = num(order.service_charge);
  const roundOff = num(order.round_off);

  const run = async (action, done) => {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await action();
      setEditing(null);
      onOrderUpdated?.(updated);
      toast({ title: done, description: `New total ${formatPrice(updated.total_amount)}.`, status: 'success', duration: 3000 });
    } catch (error) {
      toast({ title: 'The bill was not changed', description: error.message, status: 'error', duration: 6000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };

  const action = (text, onClick, label) => editable && (
    <Tooltip label={disabledReason} isDisabled={!isDisabled || !disabledReason} fontSize="xs">
      <Button size="xs" variant="link" colorScheme="blue" onClick={onClick} isDisabled={isDisabled || busy} aria-label={label}>{text}</Button>
    </Tooltip>
  );

  const saveCharge = (e) => {
    e.preventDefault();
    const error = chargeError(editing.value, region.decimals);
    if (error) { setEditing((prev) => ({ ...prev, error })); return; }
    run(() => orderService.updateCharges(order.id, { [editing.field]: editing.value.trim() }),
      editing.field === 'packing_charge' ? 'Packing charge saved' : 'Delivery charge saved');
  };

  const chargeLine = (field, label, offered) => {
    const amount = num(order[field]);
    if (editing?.field === field) {
      return (
        <FormControl as="form" onSubmit={saveCharge} isInvalid={!!editing.error}>
          <HStack spacing={2} fontSize="sm">
            <Text flex={1} color={mutedColor} fontWeight="500">{label}</Text>
            <Input size="xs" w="90px" textAlign="right" inputMode="decimal" autoFocus value={editing.value} aria-label={label} isDisabled={busy}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setEditing({ field, value: e.target.value.replace(/[^\d.]/g, ''), error: null })} />
            <Button size="xs" type="submit" colorScheme="blue" isLoading={busy}>Save</Button>
            <Button size="xs" variant="ghost" onClick={() => setEditing(null)} isDisabled={busy}>Cancel</Button>
          </HStack>
          <FormErrorMessage mt={1} fontSize="xs">{editing.error}</FormErrorMessage>
        </FormControl>
      );
    }
    if (amount <= 0 && !(editable && offered)) return null;
    return (
      <Line label={label} value={amount > 0 ? formatPrice(amount) : '—'} color={mutedColor}>
        {action(amount > 0 ? 'Edit' : 'Add', () => setEditing({ field, value: amount > 0 ? String(amount) : '', error: null }),
          `${amount > 0 ? 'Edit' : 'Add'} ${label.toLowerCase()}`)}
      </Line>
    );
  };

  return (
    <>
      {chargeLine('packing_charge', 'Packing charge', !isDineInOrder(order))}
      {chargeLine('delivery_charge', 'Delivery charge', isDeliveryOrder(order))}
      {service > 0 && (
        <Line label="Service charge" value={formatPrice(service)} color={mutedColor}>
          {action('Remove', () => run(() => orderService.setServiceCharge(order.id, false), 'Service charge removed'), 'Remove service charge')}
        </Line>
      )}
      {service <= 0 && order.service_charge_removed && (
        <Line label="Service charge removed" value="—" color={mutedColor}>
          {action('Add back', () => run(() => orderService.setServiceCharge(order.id, true), 'Service charge added back'), 'Add service charge back')}
        </Line>
      )}
      {taxes.map((tax) => (
        <Line key={`${tax.label}-${tax.rate ?? ''}`} label={taxLabel(tax, formatPrice)} value={formatPrice(tax.amount)} color={mutedColor} />
      ))}
      {Math.abs(roundOff) >= 0.005 && <Line label="Round off" value={formatPrice(roundOff)} color={mutedColor} />}
    </>
  );
};

export default ChargeLines;
