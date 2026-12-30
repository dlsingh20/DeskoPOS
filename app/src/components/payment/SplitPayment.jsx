import React from 'react';
import {
  Box, Button, Flex, FormControl, FormErrorMessage, Grid, HStack, IconButton, Input, InputGroup, InputLeftElement, Select, Text, VStack, useColorModeValue,
} from '@chakra-ui/react';
import { Plus, Trash2 } from 'lucide-react';
import { cashBack, newRow, splitAmounts } from '../../utils/splitPayment';

const MAX_ROWS = 10;
const blockSigns = (e) => ['e', 'E', '-', '+'].includes(e.key) && e.preventDefault();

/**
 * One bill paid in parts: cash and UPI, two cards, or a share per guest.
 * The last empty amount takes the rest of the bill.
 */
const SplitPayment = ({ rows, onChange, amountDue, cashTip, methods, messages, showErrors, formatPrice, currency, isDisabled }) => {
  const muted = useColorModeValue('gray.500', 'gray.400');
  const border = useColorModeValue('gray.200', 'gray.600');
  const { amounts, remaining } = splitAmounts(rows, amountDue);
  const firstCash = rows.findIndex((r) => r.methodKey === 'cash');
  const update = (key, patch) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  return (
    <VStack align="stretch" spacing={2}>
      {rows.map((row, i) => {
        const method = methods.find((m) => m.key === row.methodKey);
        const e = showErrors ? messages.rows[i] : {};
        const back = cashBack(row, amounts[i], i === firstCash ? cashTip : 0);
        return (
          <Box key={row.key} borderWidth="1px" borderColor={border} borderRadius="10px" p={2} role="group" aria-label={`Payment ${i + 1}`}>
            <Grid templateColumns="minmax(0, 1fr) minmax(0, 1fr) auto" gap={2} alignItems="start">
              <Select size="sm" borderRadius="8px" value={row.methodKey} aria-label={`Payment ${i + 1} method`} isDisabled={isDisabled}
                onChange={(ev) => update(row.key, { methodKey: ev.target.value, reference: '', received: '' })}>
                {methods.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </Select>
              <FormControl isInvalid={!!e.amount}>
                <InputGroup size="sm">
                  <InputLeftElement pointerEvents="none" color={muted}>{currency}</InputLeftElement>
                  <Input type="number" inputMode="decimal" min={0} step="0.01" borderRadius="8px" fontWeight="700" aria-label={`Payment ${i + 1} amount`}
                    value={row.amount} placeholder={row.amount === '' && amounts[i] ? amounts[i].toFixed(2) : '0.00'} isDisabled={isDisabled}
                    onKeyDown={blockSigns} onChange={(ev) => update(row.key, { amount: ev.target.value.replace(/^-/, '') })} />
                </InputGroup>
                <FormErrorMessage mt={1} fontSize="xs">{e.amount}</FormErrorMessage>
              </FormControl>
              <IconButton size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Remove payment ${i + 1}`}
                isDisabled={isDisabled || rows.length <= 2} onClick={() => onChange(rows.filter((r) => r.key !== row.key))} />
            </Grid>
            {method?.needsReference && (
              <HStack mt={2} spacing={2} align="start">
                {row.methodKey === 'card' && (
                  <Select size="sm" w="110px" flexShrink={0} borderRadius="8px" value={row.cardType} aria-label={`Payment ${i + 1} card type`} isDisabled={isDisabled}
                    onChange={(ev) => update(row.key, { cardType: ev.target.value })}>
                    <option value="credit">Credit</option>
                    <option value="debit">Debit</option>
                  </Select>
                )}
                <FormControl isInvalid={!!e.reference}>
                  <Input size="sm" borderRadius="8px" value={row.reference} maxLength={40} autoComplete="off" aria-label={`Payment ${i + 1} reference`} isDisabled={isDisabled}
                    placeholder={row.methodKey === 'card' ? 'Approval code' : 'Transaction ID / UTR'} onChange={(ev) => update(row.key, { reference: ev.target.value })} />
                  <FormErrorMessage mt={1} fontSize="xs">{e.reference}</FormErrorMessage>
                </FormControl>
              </HStack>
            )}
            {row.methodKey === 'cash' && (
              <FormControl mt={2} isInvalid={!!e.received}>
                <HStack spacing={2}>
                  <Input size="sm" type="number" inputMode="decimal" min={0} step="0.01" borderRadius="8px" flex={1} value={row.received} isDisabled={isDisabled}
                    placeholder="Cash received (optional)" aria-label={`Payment ${i + 1} cash received`} onKeyDown={blockSigns}
                    onChange={(ev) => update(row.key, { received: ev.target.value.replace(/^-/, '') })} />
                  <Text fontSize="sm" flex={1} fontWeight="600" color={back !== null && back < 0 ? 'red.500' : 'green.600'} aria-live="polite">
                    {back === null ? '' : back < 0 ? `Short ${formatPrice(-back)}` : `Return ${formatPrice(back)}`}
                  </Text>
                </HStack>
                <FormErrorMessage mt={1} fontSize="xs">{e.received}</FormErrorMessage>
              </FormControl>
            )}
          </Box>
        );
      })}
      <Flex justify="space-between" align="center" gap={3}>
        <Button size="xs" variant="ghost" leftIcon={<Plus size={12} />} isDisabled={isDisabled || rows.length >= MAX_ROWS}
          onClick={() => onChange([...rows, newRow()])}>
          Add payment
        </Button>
        <Text fontSize="sm" fontWeight="600" aria-live="polite" color={messages.total ? 'orange.500' : 'green.600'}>
          {messages.total || (Math.abs(remaining) < 0.005 ? 'The full bill is covered.' : '')}
        </Text>
      </Flex>
    </VStack>
  );
};

export default SplitPayment;
