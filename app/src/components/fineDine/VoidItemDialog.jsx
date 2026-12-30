import React, { useEffect, useState } from 'react';
import {
  Button,
  Checkbox,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  FormLabel,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Select,
  Text,
  VStack,
} from '@chakra-ui/react';
import { DIALOG_CONTENT, useDialogSize } from './responsive';
import { getCancelTicketChoice, saveCancelTicketChoice } from '../../utils/cancelTicketChoice';

export const VOID_REASONS = ['Guest changed their mind', 'Wrong item entered', 'Not available', 'Complaint about the dish', 'Took too long', 'Other'];

/**
 * Take a dish, or part of its quantity, off an order the kitchen already has.
 * Asks why, so the Cancellations report shows the reason next to who did it and who approved it.
 *
 * @param {Object} item - the order line
 * @param {number} quantity - how many to take off to start with
 * @param {boolean} inKitchen - the line is on a KOT, so a cancel ticket makes sense
 * @param {Function} onConfirm - ({ quantity, reason, printTicket })
 */
const VoidItemDialog = ({ item, quantity: initialQuantity, inKitchen, onClose, onConfirm }) => {
  const size = useDialogSize('md');
  const [quantity, setQuantity] = useState(1);
  const [choice, setChoice] = useState('');
  const [other, setOther] = useState('');
  const [printTicket, setPrintTicket] = useState(getCancelTicketChoice);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!item) return;
    setQuantity(initialQuantity);
    setChoice('');
    setOther('');
    setPrintTicket(getCancelTicketChoice());
    setShowErrors(false);
  }, [item, initialQuantity]);

  if (!item) return null;
  const reason = choice === 'Other' ? other.trim() : choice;

  const confirm = (e) => {
    e.preventDefault();
    setShowErrors(true);
    if (!reason) return;
    if (inKitchen) saveCancelTicketChoice(printTicket);
    onConfirm({ quantity, reason, printTicket: inKitchen && printTicket });
  };

  return (
    <Modal isOpen onClose={onClose} size={size} isCentered scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent as="form" onSubmit={confirm} noValidate {...DIALOG_CONTENT}>
        <ModalHeader>Take off {item.menu_item_name}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <VStack align="stretch" spacing={4}>
            {item.quantity > 1 && (
              <FormControl maxW="200px">
                <FormLabel fontSize="sm">How many</FormLabel>
                <Select value={quantity} onChange={(e) => setQuantity(Number(e.target.value))}>
                  {Array.from({ length: item.quantity }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>{n === item.quantity ? `All ${n}` : n}</option>
                  ))}
                </Select>
              </FormControl>
            )}
            <FormControl isRequired isInvalid={showErrors && !reason}>
              <FormLabel fontSize="sm">Reason</FormLabel>
              <Select placeholder="Choose a reason" value={choice} onChange={(e) => setChoice(e.target.value)}>
                {VOID_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
              </Select>
              {choice === 'Other' && (
                <Input mt={2} autoFocus placeholder="Describe the reason" aria-label="Describe the reason" value={other} maxLength={120}
                  onChange={(e) => setOther(e.target.value.replace(/[|\n]/g, ' '))} />
              )}
              <FormErrorMessage>{choice === 'Other' ? 'Describe the reason.' : 'Choose a reason.'}</FormErrorMessage>
            </FormControl>
            {inKitchen && (
              <FormControl>
                <Checkbox isChecked={printTicket} onChange={(e) => setPrintTicket(e.target.checked)}>
                  <Text fontSize="sm">Print a cancel ticket for the kitchen</Text>
                </Checkbox>
                <FormHelperText fontSize="xs">The kitchen already has this dish. The kitchen screen updates by itself.</FormHelperText>
              </FormControl>
            )}
          </VStack>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button variant="ghost" onClick={onClose}>Keep it</Button>
          <Button type="submit" colorScheme="red">Take off {item.quantity > 1 ? quantity : ''}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

export default VoidItemDialog;
