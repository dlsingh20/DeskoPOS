import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, AlertDescription, AlertIcon, Box, Button, ButtonGroup, Flex, FormControl, FormErrorMessage, FormLabel, Input, InputGroup, InputLeftAddon,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Spinner, Text, VStack, useColorModeValue, useToast,
} from '@chakra-ui/react';
import cashCounterService from '../../services/CashCounterService';
import { describeApiError } from '../../services/UserService';
import { useAccess } from '../../context/AccessContext';
import { MOVEMENT_REASONS, movementReason, num, validateAmount } from '../../utils/cashCounterUtils';
import { formatDateTime } from '../../utils/historyUtils';

/**
 * Cash put into or taken out of the drawer outside bills: small expenses, supplier payments, change,
 * cash moved to the safe. The expected cash at closing follows it. A cashier needs a manager's approval.
 */
const CashMovementDialog = ({ isOpen, onClose, shift, counterName, decimals = 2, currencySymbol = '', formatPrice, timeZone, onSaved }) => {
  const toast = useToast();
  const { requestApproval } = useAccess();
  const line = useColorModeValue('gray.200', 'gray.700');
  const muted = useColorModeValue('gray.500', 'gray.400');
  const [type, setType] = useState('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [movements, setMovements] = useState(null);
  const shiftId = shift?.id;

  const reset = useCallback(() => {
    setAmount('');
    setReason('');
    setNote('');
    setShowErrors(false);
    setError(null);
  }, []);

  useEffect(() => {
    if (!isOpen || !shiftId) return undefined;
    let cancelled = false;
    setType('out');
    reset();
    setMovements(null);
    cashCounterService.listMovements(shiftId).then((rows) => { if (!cancelled) setMovements(rows); });
    return () => { cancelled = true; };
  }, [isOpen, shiftId, reset]);

  if (!shift) return null;

  const errors = {
    amount: validateAmount(amount, decimals) || (num(amount) > 0 ? null : 'Enter more than 0.'),
    reason: reason ? null : 'Choose a reason.',
    note: reason === 'other' && !note.trim() ? 'Say what it was for.' : null,
  };
  const shown = (key) => (showErrors ? errors[key] : null);

  const save = async (e) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean) || saving) return;
    setSaving(true);
    setError(null);
    try {
      const value = num(amount).toFixed(decimals);
      const label = MOVEMENT_REASONS[type].find((r) => r.key === reason).label;
      const approver = await requestApproval({
        permission: 'cash.movement',
        title: `${type === 'in' ? 'Cash in' : 'Cash out'} of ${formatPrice(num(value))}`,
        detail: `${label}${note.trim() ? `: ${note.trim()}` : ''}. ${counterName}.`,
        context: { type, amount: value, reason },
      });
      if (!approver) return;
      const saved = await cashCounterService.addMovement(shiftId, { type, amount: value, reason, note, approvalId: approver.approvalId || null });
      setMovements((rows) => [...(rows || []), saved]);
      toast({ title: type === 'in' ? 'Cash in saved' : 'Cash out saved', description: `${formatPrice(num(value))} · ${label}`, status: 'success', duration: 3000 });
      reset();
      onSaved?.(saved);
    } catch (err) {
      setError(describeApiError(err, 'Could not save it.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={saving ? () => {} : onClose} isCentered size="md" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent as="form" onSubmit={save} noValidate borderRadius="16px" mx={4}>
        <ModalHeader>
          Cash in or out
          <Text fontSize="sm" fontWeight="400" color={muted}>{counterName}</Text>
        </ModalHeader>
        <ModalCloseButton isDisabled={saving} />
        <ModalBody>
          <VStack align="stretch" spacing={4}>
            <ButtonGroup isAttached size="sm" role="radiogroup" aria-label="Cash in or out">
              {[['out', 'Cash out'], ['in', 'Cash in']].map(([key, label]) => (
                <Button key={key} flex={1} role="radio" aria-checked={type === key} colorScheme={type === key ? 'blue' : 'gray'}
                  variant={type === key ? 'solid' : 'outline'} onClick={() => { setType(key); setReason(''); }}>{label}</Button>
              ))}
            </ButtonGroup>
            <FormControl isRequired isInvalid={!!shown('amount')}>
              <FormLabel fontSize="sm">Amount</FormLabel>
              <InputGroup>
                {currencySymbol && <InputLeftAddon>{currencySymbol}</InputLeftAddon>}
                <Input value={amount} inputMode="decimal" autoFocus onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
              </InputGroup>
              <FormErrorMessage>{errors.amount}</FormErrorMessage>
            </FormControl>
            <FormControl isRequired isInvalid={!!shown('reason')}>
              <FormLabel fontSize="sm">Reason</FormLabel>
              <Select placeholder="Choose a reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                {MOVEMENT_REASONS[type].map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </Select>
              <FormErrorMessage>{errors.reason}</FormErrorMessage>
            </FormControl>
            <FormControl isRequired={reason === 'other'} isInvalid={!!shown('note')}>
              <FormLabel fontSize="sm">Note</FormLabel>
              <Input value={note} maxLength={200} placeholder={type === 'in' ? 'e.g. coins from the safe' : 'e.g. vegetables, bill 214'} onChange={(e) => setNote(e.target.value)} />
              <FormErrorMessage>{errors.note}</FormErrorMessage>
            </FormControl>
            {error && <Alert status="error" borderRadius="10px" fontSize="sm"><AlertIcon /><AlertDescription>{error}</AlertDescription></Alert>}
            <Box>
              <Text fontSize="xs" fontWeight="700" color={muted} textTransform="uppercase" mb={1}>This shift</Text>
              {movements === null && <Spinner size="sm" />}
              {movements?.length === 0 && <Text fontSize="sm" color={muted}>Nothing yet.</Text>}
              {(movements || []).map((mv) => (
                <Flex key={mv.id} justify="space-between" gap={3} fontSize="sm" py={1.5} borderTopWidth="1px" borderColor={line}>
                  <Box minW={0}>
                    <Text>{movementReason(mv)}{mv.note ? `: ${mv.note}` : ''}</Text>
                    <Text fontSize="xs" color={muted}>
                      {[formatDateTime(mv.created_at, timeZone), mv.created_by?.name, mv.approved_by?.name && `approved by ${mv.approved_by.name}`].filter(Boolean).join(' · ')}
                    </Text>
                  </Box>
                  <Text fontWeight="600" whiteSpace="nowrap" color={mv.type === 'in' ? 'green.600' : 'red.500'}>
                    {mv.type === 'in' ? '+' : '−'} {formatPrice(num(mv.amount))}
                  </Text>
                </Flex>
              ))}
            </Box>
          </VStack>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button variant="ghost" onClick={onClose} isDisabled={saving}>Close</Button>
          <Button type="submit" colorScheme="blue" isLoading={saving} loadingText="Saving">Save</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export default CashMovementDialog;
