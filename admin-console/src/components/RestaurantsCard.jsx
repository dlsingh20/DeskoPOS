import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, AlertIcon, Badge, Box, Button, Center, Flex, FormControl, FormLabel, Heading, HStack, Input, ListItem, Modal,
  ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Spinner, Stack, Text, UnorderedList,
  useToast,
} from '@chakra-ui/react';
import { platform } from '../api';
import { formatDate } from '../format';

const LABELS = [
  ['orders', 'order', 'orders'],
  ['invoices', 'invoice', 'invoices'],
  ['kots', 'KOT', 'KOTs'],
  ['payments', 'payment', 'payments'],
  ['refunds', 'refund', 'refunds'],
  ['credit_pay', 'Credit Pay bill', 'Credit Pay bills'],
  ['shifts', 'cash counter shift', 'cash counter shifts'],
];

const day = (value) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
const sameName = (a, b) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
const hasData = (outlet) => Object.values(outlet.counts).some((n) => n > 0);
const period = (o) => (o.first_order_date === o.last_order_date
  ? day(o.first_order_date) : `${day(o.first_order_date)} to ${day(o.last_order_date)}`);

/** Clear test data / Mark as live: both need the restaurant name typed */
function ConfirmModal({ type, tenant, outlet, onClose, onDone, onChanged }) {
  const clearing = type === 'clear';
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const confirm = async (e) => {
    e.preventDefault();
    if (busy || !sameName(name, outlet.name)) return;
    setBusy(true);
    setError('');
    try {
      onDone(await (clearing
        ? platform.clearTestData(tenant.id, outlet.id, name, outlet.counts)
        : platform.goLive(tenant.id, outlet.id, name)));
    } catch (err) {
      setError(err.message);
      setBusy(false);
      if (err.code === 'data_changed') {
        setName('');
        onChanged();
      }
    }
  };

  return (
    <Modal isOpen onClose={busy ? () => {} : onClose} isCentered size="lg" closeOnOverlayClick={false}>
      <ModalOverlay />
      <ModalContent mx={4} as="form" onSubmit={confirm}>
        <ModalHeader>{clearing ? 'Clear test data of' : 'Mark as live:'} {outlet.name}{clearing ? '?' : ''}</ModalHeader>
        <ModalCloseButton isDisabled={busy} />
        <ModalBody>
          {error && <Alert status="error" borderRadius="md" mb={3}><AlertIcon />{error}</Alert>}
          {clearing ? (
            <Stack spacing={3}>
              <Box>
                <Text fontWeight="semibold">Removed{outlet.first_order_date ? ` (orders of ${period(outlet)})` : ''}</Text>
                <UnorderedList>
                  {LABELS.filter(([k]) => outlet.counts[k] > 0).map(([k, one, many]) => (
                    <ListItem key={k}>{outlet.counts[k]} {outlet.counts[k] === 1 ? one : many}</ListItem>
                  ))}
                  <ListItem>Order, KOT and invoice numbers start again from 1</ListItem>
                </UnorderedList>
              </Box>
              <Text><b>Kept:</b> menu, taxes, tables and QR codes, staff, counters, print settings and the audit log.</Text>
              {(outlet.counts.open_orders > 0 || outlet.counts.open_shifts > 0) && (
                <Alert status="warning" borderRadius="md"><AlertIcon />
                  <Text>
                    Still open: {outlet.counts.open_orders} order(s) and {outlet.counts.open_shifts} counter shift(s).
                    They are removed too. Ask staff to reload the POS afterwards.
                  </Text>
                </Alert>
              )}
              <Text fontSize="sm" color="gray.600">A backup is saved first. The console can download it, but not put it back.</Text>
            </Stack>
          ) : (
            <Stack spacing={3}>
              <Text>From now on its bills are real tax records, so they can't be cleared any more. This can't be undone here.</Text>
              {hasData(outlet) && (
                <Alert status="warning" borderRadius="md"><AlertIcon />
                  It still has {outlet.counts.orders} order(s). If they are test orders, clear them first.
                </Alert>
              )}
            </Stack>
          )}
          <FormControl isRequired mt={4}>
            <FormLabel>Type the restaurant name to confirm</FormLabel>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={outlet.name} autoComplete="off" />
          </FormControl>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button variant="ghost" colorScheme="gray" onClick={onClose} isDisabled={busy}>Cancel</Button>
          <Button type="submit" colorScheme={clearing ? 'red' : 'green'} isLoading={busy} isDisabled={!sameName(name, outlet.name)}>
            {clearing ? 'Clear test data' : 'Mark as live'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** The client's restaurants: clear test orders before go-live, then lock them as live */
export default function RestaurantsCard({ tenant, manage }) {
  const toast = useToast();
  const [outlets, setOutlets] = useState(null);
  const [error, setError] = useState('');
  const [modal, setModal] = useState(null); // { type, id }

  const load = useCallback(() => platform.outlets(tenant.id)
    .then((list) => { setOutlets(list); setError(''); })
    .catch((err) => setError(err.message)), [tenant.id]);
  useEffect(() => { load(); }, [load]);

  // Fresh numbers each time: orders may have been placed since the page opened
  const open = async (type, id) => { await load(); setModal({ type, id }); };
  const download = (backup) => platform.downloadTestDataBackup(tenant.id, backup)
    .catch((err) => toast({ status: 'error', title: 'Could not download the backup', description: err.message }));
  const selected = modal && outlets?.find((o) => o.id === modal.id);

  return (
    <Box bg="white" borderWidth="1px" borderRadius="lg" p={4}>
      <Heading size="sm" mb={3}>Restaurants</Heading>
      {error && <Alert status="error" borderRadius="md" mb={3}><AlertIcon />{error}</Alert>}
      {!outlets && !error && <Center py={4}><Spinner /></Center>}
      <Stack spacing={4}>
        {outlets?.map((o) => (
          <Box key={o.id}>
            <Flex align="center" gap={3} wrap="wrap">
              <Box flex="1" minW="48">
                <HStack>
                  <Text fontWeight="semibold">{o.name}</Text>
                  <Badge colorScheme={o.went_live_at ? 'green' : 'yellow'}>{o.went_live_at ? 'Live' : 'Not live'}</Badge>
                </HStack>
                <Text fontSize="sm" color="gray.600">
                  {o.counts.orders} orders, {o.counts.payments} payments, {o.counts.shifts} shifts
                  {o.went_live_at && ` · live since ${formatDate(o.went_live_at)}`}
                </Text>
              </Box>
              {manage && !o.went_live_at && (
                <HStack>
                  <Button size="sm" variant="outline" colorScheme="red" isDisabled={!hasData(o)}
                    onClick={() => open('clear', o.id)}>Clear test data</Button>
                  <Button size="sm" colorScheme="green" onClick={() => open('live', o.id)}>Mark as live</Button>
                </HStack>
              )}
            </Flex>
            {o.backups.map((b) => (
              <Text key={b.id} fontSize="sm" color="gray.600">
                {b.counts.orders} test orders cleared {formatDate(b.created_at)}{b.created_by ? ` by ${b.created_by}` : ''}
                {manage && <Button size="xs" variant="link" ml={2} onClick={() => download(b)}>Download backup</Button>}
              </Text>
            ))}
          </Box>
        ))}
      </Stack>
      {selected && (
        <ConfirmModal type={modal.type} tenant={tenant} outlet={selected} onClose={() => setModal(null)} onChanged={load}
          onDone={(updated) => {
            setOutlets((list) => list.map((o) => (o.id === updated.id ? updated : o)));
            setModal(null);
            toast({ status: 'success', title: modal.type === 'clear' ? `Test data of ${updated.name} cleared` : `${updated.name} is live` });
          }} />
      )}
    </Box>
  );
}
