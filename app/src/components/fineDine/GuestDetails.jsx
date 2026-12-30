import React, { useState } from 'react';
import { Box, Button, Flex, FormControl, FormErrorMessage, HStack, Input, SimpleGrid, Text, Textarea, useColorModeValue, useToast } from '@chakra-ui/react';
import orderService from '../../services/OrderService';
import { guestErrors, guestFrom, toGuestBody } from '../../utils/guestDetails';

/** Name, phone and (for deliveries) address inputs */
export const GuestFields = ({ guest, onChange, isDelivery, errors = {}, isDisabled }) => {
  const inputBg = useColorModeValue('white', 'gray.800');
  const set = (key) => (e) => onChange({ ...guest, [key]: e.target.value });
  return (
    <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={2}>
      <FormControl>
        <Input size="sm" bg={inputBg} placeholder="Customer name (optional)" aria-label="Customer name" value={guest.name}
          maxLength={100} onChange={set('name')} isDisabled={isDisabled} />
      </FormControl>
      <FormControl isInvalid={!!errors.phone} isRequired={isDelivery}>
        <Input size="sm" bg={inputBg} type="tel" inputMode="tel" placeholder={isDelivery ? 'Phone number' : 'Phone number (optional)'}
          aria-label="Customer phone" value={guest.phone} maxLength={15} onChange={set('phone')} isDisabled={isDisabled} />
        <FormErrorMessage mt={1} fontSize="xs">{errors.phone}</FormErrorMessage>
      </FormControl>
      {isDelivery && (
        <FormControl isInvalid={!!errors.address} isRequired gridColumn={{ sm: 'span 2' }}>
          <Textarea size="sm" bg={inputBg} rows={2} placeholder="Delivery address" aria-label="Delivery address" value={guest.address}
            maxLength={300} onChange={set('address')} isDisabled={isDisabled} />
          <FormErrorMessage mt={1} fontSize="xs">{errors.address}</FormErrorMessage>
        </FormControl>
      )}
    </SimpleGrid>
  );
};

/** Who a takeaway or delivery order is for, with Edit while it is open */
const GuestDetails = ({ order, isDelivery, canEdit, onOrderUpdated }) => {
  const toast = useToast();
  const muted = useColorModeValue('gray.500', 'gray.400');
  const line = useColorModeValue('gray.200', 'gray.700');
  const [guest, setGuest] = useState(null);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const saved = guestFrom(order);
  const errors = guest ? guestErrors(guest, isDelivery) : {};

  const save = async (e) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.keys(errors).length || saving) return;
    setSaving(true);
    try {
      onOrderUpdated?.(await orderService.updateGuestDetails(order.id, toGuestBody(guest, isDelivery)));
      setGuest(null);
    } catch (error) {
      toast({ title: 'Could not save the guest details', description: error.message, status: 'error', duration: 6000, isClosable: true });
    } finally {
      setSaving(false);
    }
  };

  if (guest) {
    return (
      <Box as="form" onSubmit={save} mb={3} pb={3} borderBottomWidth="1px" borderColor={line}>
        <GuestFields guest={guest} onChange={setGuest} isDelivery={isDelivery} errors={showErrors ? errors : {}} isDisabled={saving} />
        <HStack mt={2} justify="flex-end">
          <Button size="xs" variant="ghost" onClick={() => setGuest(null)} isDisabled={saving}>Cancel</Button>
          <Button size="xs" colorScheme="blue" type="submit" isLoading={saving}>Save</Button>
        </HStack>
      </Box>
    );
  }
  const who = [saved.name, saved.phone].filter(Boolean).join(' · ');
  if (!who && !saved.address && !canEdit) return null;
  return (
    <Flex mb={3} pb={3} borderBottomWidth="1px" borderColor={line} justify="space-between" align="flex-start" gap={3} fontSize="sm">
      <Box minW={0}>
        <Text fontWeight="600" color={who ? undefined : muted}>{who || 'No customer details'}</Text>
        {saved.address && <Text color={muted} whiteSpace="pre-line">{saved.address}</Text>}
      </Box>
      {canEdit && (
        <Button size="xs" variant="link" colorScheme="blue" onClick={() => { setShowErrors(false); setGuest(saved); }} aria-label="Edit customer details" flexShrink={0}>
          {who || saved.address ? 'Edit' : 'Add'}
        </Button>
      )}
    </Flex>
  );
};

export default GuestDetails;
